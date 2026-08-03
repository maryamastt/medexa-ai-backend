import jwt
from django.conf import settings
from django.contrib.auth import get_user_model
from django.utils import timezone
from jwt import PyJWKClient
from rest_framework import authentication, exceptions


class CognitoJWTAuthentication(authentication.BaseAuthentication):
    """
    Verify Authorization: Bearer <JWT> from Cognito (or HS256 local secret).
    Maps immutable Cognito `sub` → local users row (ijaza login identity).
    """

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
        user = self._get_or_create_from_claims(claims)
        return (user, claims)

    def _verify_token(self, token: str) -> dict:
        pool_id = settings.COGNITO_USER_POOL_ID
        client_id = settings.COGNITO_APP_CLIENT_ID
        region = settings.COGNITO_REGION

        if pool_id and client_id:
            issuer = f"https://cognito-idp.{region}.amazonaws.com/{pool_id}"
            jwks_url = f"{issuer}/.well-known/jwks.json"
            try:
                jwks_client = PyJWKClient(jwks_url)
                signing_key = jwks_client.get_signing_key_from_jwt(token)
                return jwt.decode(
                    token,
                    signing_key.key,
                    algorithms=["RS256"],
                    audience=client_id,
                    issuer=issuer,
                    options={"verify_at_hash": False},
                )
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

    def _get_or_create_from_claims(self, claims: dict):
        User = get_user_model()
        sub = claims.get("sub")
        email = (claims.get("email") or f"{sub}@users.medexa.local").lower()
        if not sub:
            raise exceptions.AuthenticationFailed("Token missing sub.")

        role = claims.get("custom:role") or claims.get("role") or User.Role.CLINICIAN
        if role not in User.Role.values:
            role = User.Role.CLINICIAN

        full_name = claims.get("name") or claims.get("given_name") or email.split("@")[0]

        user = User.objects.filter(cognito_sub=sub).first()
        if user is None:
            user = User.objects.filter(email__iexact=email).first()

        if user:
            updates = []
            if not user.cognito_sub:
                user.cognito_sub = sub
                updates.append("cognito_sub")
            if user.role != role and claims.get("custom:role"):
                user.role = role
                updates.append("role")
            user.last_login_at = timezone.now()
            updates.append("last_login_at")
            user.save(update_fields=list(dict.fromkeys(updates + ["updated_at"])))
            return user

        return User.objects.create_user(
            email=email,
            full_name=full_name,
            password=None,
            cognito_sub=sub,
            role=role,
            auth_provider=User.AuthProvider.COGNITO,
            last_login_at=timezone.now(),
        )
