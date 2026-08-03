from drf_spectacular.extensions import OpenApiAuthenticationExtension


class CognitoJWTAuthenticationScheme(OpenApiAuthenticationExtension):
    target_class = "apps.accounts.authentication.CognitoJWTAuthentication"
    name = "BearerAuth"

    def get_security_definition(self, auto_schema):
        return {
            "type": "http",
            "scheme": "bearer",
            "bearerFormat": "JWT",
            "description": (
                "Cognito access/id token from ijaza-fe login. "
                "Header: Authorization: Bearer <token>"
            ),
        }
