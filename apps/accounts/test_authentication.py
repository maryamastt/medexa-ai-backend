from unittest.mock import Mock, patch

from django.test import SimpleTestCase, override_settings
from rest_framework.exceptions import AuthenticationFailed

from apps.accounts.authentication import CognitoJWTAuthentication


@override_settings(
    COGNITO_REGION="me-central-1",
    COGNITO_USER_POOL_ID="me-central-1_test",
    COGNITO_APP_CLIENT_ID="browser-client",
    COGNITO_ALLOWED_TOKEN_USES=frozenset({"access"}),
)
class CognitoTokenVerificationTests(SimpleTestCase):
    @patch("apps.accounts.authentication.jwt.decode")
    @patch("apps.accounts.authentication._jwks_client")
    def test_accepts_access_token_client_id(self, jwks_client, decode):
        jwks_client.return_value.get_signing_key_from_jwt.return_value = Mock(key="key")
        decode.return_value = {
            "sub": "user-1",
            "token_use": "access",
            "client_id": "browser-client",
        }

        claims = CognitoJWTAuthentication()._verify_token("token")

        self.assertEqual(claims["sub"], "user-1")
        self.assertFalse(decode.call_args.kwargs["options"]["verify_aud"])

    @patch("apps.accounts.authentication.jwt.decode")
    @patch("apps.accounts.authentication._jwks_client")
    def test_rejects_disallowed_token_use(self, jwks_client, decode):
        jwks_client.return_value.get_signing_key_from_jwt.return_value = Mock(key="key")
        decode.return_value = {
            "sub": "user-1",
            "token_use": "id",
            "aud": "browser-client",
        }

        with self.assertRaises(AuthenticationFailed):
            CognitoJWTAuthentication()._verify_token("token")

    @patch("apps.accounts.authentication.jwt.decode")
    @patch("apps.accounts.authentication._jwks_client")
    def test_rejects_access_token_for_another_client(self, jwks_client, decode):
        jwks_client.return_value.get_signing_key_from_jwt.return_value = Mock(key="key")
        decode.return_value = {
            "sub": "user-1",
            "token_use": "access",
            "client_id": "other-client",
        }

        with self.assertRaises(AuthenticationFailed):
            CognitoJWTAuthentication()._verify_token("token")
