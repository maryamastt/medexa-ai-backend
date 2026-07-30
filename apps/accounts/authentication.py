import datetime

import jwt
from django.conf import settings
from django.utils import timezone
from rest_framework import authentication, exceptions


def get_jwt_secret() -> str:
    secret = settings.JWT_SIGNING_SECRET or ""
    if not secret:
        if settings.DEBUG:
            return "dev-medexa-jwt-secret-change-me-32b"
        raise RuntimeError("JWT_SIGNING_SECRET must be set when DEBUG is False")
    return secret


def issue_access_token(user) -> str:
    ttl_hours = int(getattr(settings, "JWT_ACCESS_TTL_HOURS", 24))
    now = timezone.now()
    payload = {
        "sub": str(user.pk),
        "email": user.email,
        "role": user.role,
        "org_id": user.organization_id,
        "iss": "medexa",
        "iat": int(now.timestamp()),
        "exp": int((now + datetime.timedelta(hours=ttl_hours)).timestamp()),
    }
    return jwt.encode(payload, get_jwt_secret(), algorithm="HS256")


class MedexaJWTAuthentication(authentication.BaseAuthentication):
    """Verify Authorization: Bearer <Medexa HS256 JWT> from signup/signin."""

    def authenticate(self, request):
        auth = authentication.get_authorization_header(request).split()
        if not auth:
            return None
        if auth[0].lower() != b"bearer":
            return None
        if len(auth) != 2:
            raise exceptions.AuthenticationFailed("Invalid Bearer header.")

        token = auth[1].decode("utf-8")
        try:
            claims = jwt.decode(
                token,
                get_jwt_secret(),
                algorithms=["HS256"],
                options={"require": ["sub", "exp"]},
            )
        except Exception as exc:
            raise exceptions.AuthenticationFailed(f"Invalid token: {exc}") from exc

        from apps.accounts.models import User

        try:
            user = User.objects.get(pk=claims["sub"], is_active=True)
        except User.DoesNotExist as exc:
            raise exceptions.AuthenticationFailed("User not found.") from exc
        return (user, claims)


class CognitoJWTAuthentication(authentication.BaseAuthentication):
    """
    Legacy Cognito verifier (kept for future federation).
    Not used as the default authentication class.
    """

    def authenticate(self, request):
        return None
