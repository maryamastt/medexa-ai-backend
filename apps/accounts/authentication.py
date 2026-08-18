"""
Cognito-JWT authentication → AppUser (§3.3.1).
Django password auth is unused; Cognito (or local HS256 JWT) is the IdP.
"""
from __future__ import annotations

import uuid
from functools import lru_cache

import jwt
from django.conf import settings
from django.contrib.auth import get_user_model
from django.utils import timezone
from jwt import PyJWKClient
from rest_framework import authentication, exceptions

from apps.accounts.models import LoginAudit, Role, Tenant, UserRole
from apps.common.enums import AuthEvent
from apps.common.tenancy import set_tenant_context


@lru_cache(maxsize=4)
def _jwks_client(url):
    return PyJWKClient(
        url,
        cache_keys=True,
        cache_jwk_set=True,
        lifespan=settings.COGNITO_JWKS_CACHE_SECONDS,
    )


class CognitoJWTAuthentication(authentication.BaseAuthentication):
    def authenticate_header(self, request):
        return "Bearer"

    """Verify Authorization: Bearer <JWT> and map `sub` → app_user."""

    def authenticate(self, request):
        auth = authentication.get_authorization_header(request).split()
        if not auth:
            return None
        if auth[0].lower() != b"bearer":
            return None
        if len(auth) != 2:
            raise exceptions.AuthenticationFailed("Invalid Bearer header.")

        token = auth[1].decode("utf-8")
        claims = self._verify_token(token)
        user = self._get_or_create_from_claims(claims, request)
        return (user, claims)

    def _verify_token(self, token: str) -> dict:
        pool_id = settings.COGNITO_USER_POOL_ID
        client_id = settings.COGNITO_APP_CLIENT_ID
        region = settings.COGNITO_REGION

        if pool_id and client_id:
            issuer = f"https://cognito-idp.{region}.amazonaws.com/{pool_id}"
            jwks_url = f"{issuer}/.well-known/jwks.json"
            try:
                jwks_client = _jwks_client(jwks_url)
                signing_key = jwks_client.get_signing_key_from_jwt(token)
                claims = jwt.decode(
                    token,
                    signing_key.key,
                    algorithms=["RS256"],
                    issuer=issuer,
                    options={"verify_at_hash": False, "verify_aud": False},
                )
                token_use = str(claims.get("token_use") or "").lower()
                if token_use not in settings.COGNITO_ALLOWED_TOKEN_USES:
                    raise ValueError(f"Cognito token_use {token_use!r} is not allowed.")
                token_client = claims.get("client_id") if token_use == "access" else claims.get("aud")
                if isinstance(token_client, (list, tuple)):
                    client_matches = client_id in token_client
                else:
                    client_matches = token_client == client_id
                if not client_matches:
                    raise ValueError("Cognito token was issued for a different app client.")
                return claims
            except Exception as exc:
                raise exceptions.AuthenticationFailed(
                    f"Invalid Cognito token: {exc}"
                ) from exc

        secret = settings.JWT_SIGNING_SECRET
        if secret:
            try:
                return jwt.decode(
                    token,
                    secret,
                    algorithms=["HS256"],
                    options={"require": ["sub"]},
                )
            except Exception as exc:
                raise exceptions.AuthenticationFailed(f"Invalid JWT: {exc}") from exc

        raise exceptions.AuthenticationFailed(
            "Auth is not configured. Set Cognito pool/client or JWT_SIGNING_SECRET."
        )

    def _get_or_create_from_claims(self, claims: dict, request):
        User = get_user_model()
        sub = claims.get("sub")
        email = (claims.get("email") or f"{sub}@users.medexa.local").lower()
        if not sub:
            raise exceptions.AuthenticationFailed("Token missing sub.")

        role_key = (claims.get("custom:role") or claims.get("role") or "reviewer").lower()
        if role_key not in ("admin", "reviewer"):
            role_key = "reviewer"

        display_name = (
            claims.get("name") or claims.get("given_name") or email.split("@")[0]
        )

        # app_user is RLS tenant-scoped (§3.3.1): a Cognito token that already
        # carries the tenant claim lets us set RLS context *before* the user
        # lookup, so that lookup sees the row instead of being filtered out.
        # ponytail: a token with no tenant claim (dev/local JWTs, no per-tenant
        # Cognito attribute configured yet) can't resolve which tenant to scope
        # to ahead of the lookup — that path only works while the DB connection
        # bypasses RLS (the current superuser connection). Upgrade path: once
        # this app connects as the restricted `medexa_app` role, either always
        # mint `custom:tenant_id` in Cognito, or run this one lookup through a
        # bypass-RLS service connection keyed on cognito_sub only.
        claimed_tenant_id = claims.get("custom:tenant_id")
        if claimed_tenant_id:
            set_tenant_context(claimed_tenant_id)

        user = User.objects.filter(cognito_sub=sub).first()
        if user is None:
            user = User.objects.filter(email__iexact=email).first()

        if user:
            updates = []
            if not user.cognito_sub:
                user.cognito_sub = sub
                updates.append("cognito_sub")
            user.last_login_at = timezone.now()
            updates.append("last_login_at")
            user.save(update_fields=list(dict.fromkeys(updates + ["updated_at"])))
        else:
            tenant = self._resolve_tenant(claims)
            user = User.objects.create_user(
                email=email,
                display_name=display_name,
                cognito_sub=sub,
                tenant=tenant,
                last_login_at=timezone.now(),
            )

        self._ensure_role(user, role_key)
        self._record_login(user, email, request)
        # RLS (§3.8.3): everything this request does from here on must be
        # scoped to the authenticated user's tenant.
        set_tenant_context(user.tenant_id)
        return user

    def _resolve_tenant(self, claims: dict) -> Tenant:
        """app_user.tenant_id is NOT NULL (§3.3.1); resolve from the JWT or fall
        back to a single default tenant for deployments that don't yet mint a
        per-tenant Cognito claim."""
        tenant_id = claims.get("custom:tenant_id")
        if tenant_id:
            tenant = Tenant.objects.filter(id=tenant_id).first()
            if tenant:
                return tenant
        slug = claims.get("custom:tenant_slug") or "default"
        tenant, _ = Tenant.objects.get_or_create(
            slug=slug, defaults={"name": slug.replace("-", " ").title()}
        )
        return tenant

    def _ensure_role(self, user, role_key: str):
        role, _ = Role.objects.get_or_create(
            key=role_key,
            defaults={"name": role_key.title(), "scopes": [], "is_system": True},
        )
        if user.tenant_id and not user.user_roles.filter(role=role).exists():
            UserRole.objects.get_or_create(
                tenant=user.tenant, user=user, role=role
            )

    def _record_login(self, user, email: str, request):
        ip = None
        ua = None
        if request is not None:
            ip = request.META.get("REMOTE_ADDR")
            ua = request.META.get("HTTP_USER_AGENT", "")[:500]
        LoginAudit.objects.create(
            tenant=user.tenant,
            user=user,
            email_attempted=email,
            event=AuthEvent.LOGIN_SUCCESS,
            ip=ip,
            user_agent=ua,
        )
