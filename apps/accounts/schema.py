from drf_spectacular.extensions import OpenApiAuthenticationExtension


class MedexaJWTAuthenticationScheme(OpenApiAuthenticationExtension):
    target_class = "apps.accounts.authentication.MedexaJWTAuthentication"
    name = "BearerAuth"

    def get_security_definition(self, auto_schema):
        return {
            "type": "http",
            "scheme": "bearer",
            "bearerFormat": "JWT",
            "description": (
                "Medexa access JWT from POST /api/auth/signin/ or /api/auth/signup/. "
                "Header: Authorization: Bearer <token>"
            ),
        }
