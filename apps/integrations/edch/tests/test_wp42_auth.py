"""
WP-42 — EDCH / DHPO connection & authentication tests.

Uses injectable credential providers; no real AWS or EDCH network calls.
"""
from __future__ import annotations

import io
import json
from unittest.mock import MagicMock

from django.test import SimpleTestCase, TestCase, override_settings

from apps.accounts.models import Tenant
from apps.integrations.edch.auth import EdchAuthClient
from apps.integrations.edch.client_base import EdchClient
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.credentials import (
    EdchCredentials,
    SecretsManagerCredentialProvider,
    StaticCredentialProvider,
    credentials_from_payload,
    get_credential_provider,
)
from apps.integrations.edch.exceptions import (
    EdchConfigurationError,
    EdchConnectivityError,
    EdchCredentialError,
    EdchSenderIdError,
)
from apps.integrations.edch.sender import resolve_sender_id


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_USE_LOCAL_CREDENTIALS=False,
    EDCH_LOCAL_CREDENTIALS_JSON="",
)
class EdchSettingsTests(SimpleTestCase):
    def test_settings_expose_disposition_flag(self):
        cfg = get_edch_settings()
        self.assertEqual(cfg.environment, "TEST")
        self.assertEqual(cfg.disposition_flag, "TEST")
        self.assertEqual(cfg.base_url, "https://edch.test.local")
        self.assertIn("{tenant_id}", cfg.secret_name_template)

    def test_secret_name_for_tenant(self):
        cfg = get_edch_settings()
        name = cfg.secret_name_for_tenant("tenant-1")
        self.assertEqual(name, "medexa/test/edch/tenant-1")

    @override_settings(EDCH_ENVIRONMENT="STAGING")
    def test_invalid_environment_rejected(self):
        with self.assertRaises(EdchConfigurationError):
            get_edch_settings()

    @override_settings(EDCH_BASE_URL="")
    def test_missing_base_url_rejected(self):
        with self.assertRaises(EdchConfigurationError):
            get_edch_settings()

    @override_settings(
        EDCH_ENVIRONMENT="PRODUCTION",
        EDCH_BASE_URL="https://edch.prod.local",
        EDCH_LOCAL_CREDENTIALS_JSON='{"x": {"username": "u", "password": "p"}}',
        EDCH_USE_LOCAL_CREDENTIALS=False,
    )
    def test_local_credentials_forbidden_in_production(self):
        with self.assertRaises(EdchConfigurationError):
            get_edch_settings()


class EdchCredentialsUnitTests(SimpleTestCase):
    def test_repr_redacts_password(self):
        creds = EdchCredentials(username="facility-user", password="super-secret")
        text = repr(creds)
        self.assertIn("facility-user", text)
        self.assertIn("***", text)
        self.assertNotIn("super-secret", text)

    def test_payload_requires_username_password(self):
        with self.assertRaises(EdchCredentialError) as ctx:
            credentials_from_payload({"username": "u"}, secret_ref="s")
        # Names the missing field; must not echo any secret value.
        self.assertIn("password", str(ctx.exception))
        self.assertNotIn("super-secret", str(ctx.exception))

    def test_static_provider(self):
        provider = StaticCredentialProvider(
            {"t1": {"username": "u1", "password": "p1", "mailbox_id": "mb-1"}}
        )
        creds = provider.get_for_tenant("t1")
        self.assertEqual(creds.username, "u1")
        self.assertEqual(creds.mailbox_id, "mb-1")

    def test_static_provider_missing_tenant(self):
        provider = StaticCredentialProvider({})
        with self.assertRaises(EdchCredentialError):
            provider.get_for_tenant("missing")

    def test_secrets_manager_provider_parses_secret(self):
        client = MagicMock()
        client.get_secret_value.return_value = {
            "SecretString": json.dumps(
                {"username": "sm-user", "password": "sm-pass", "api_key": "k"}
            )
        }
        with override_settings(
            EDCH_BASE_URL="https://edch.test.local",
            EDCH_ENVIRONMENT="TEST",
            EDCH_USE_LOCAL_CREDENTIALS=False,
            EDCH_LOCAL_CREDENTIALS_JSON="",
            EDCH_CREDENTIAL_CACHE_TTL_SECONDS=60,
        ):
            provider = SecretsManagerCredentialProvider(
                edch_settings=get_edch_settings(),
                client=client,
            )
            creds = provider.get_for_tenant("abc")
            self.assertEqual(creds.username, "sm-user")
            self.assertEqual(creds.password, "sm-pass")
            client.get_secret_value.assert_called_once()
            # cache hit — second call does not re-fetch
            provider.get_for_tenant("abc")
            self.assertEqual(client.get_secret_value.call_count, 1)

    def test_secrets_manager_failure_has_no_secret_in_message(self):
        client = MagicMock()
        client.get_secret_value.side_effect = RuntimeError("boom password=leaked")
        with override_settings(
            EDCH_BASE_URL="https://edch.test.local",
            EDCH_ENVIRONMENT="TEST",
            EDCH_USE_LOCAL_CREDENTIALS=False,
            EDCH_LOCAL_CREDENTIALS_JSON="",
        ):
            provider = SecretsManagerCredentialProvider(
                edch_settings=get_edch_settings(),
                client=client,
            )
            with self.assertRaises(EdchCredentialError) as ctx:
                provider.get_for_tenant("abc")
            self.assertNotIn("leaked", str(ctx.exception))
            self.assertNotIn("password=", str(ctx.exception))

    def test_lld_bundled_document_picks_environment_and_tenant(self):
        doc = {
            "environments": {
                "test": {
                    "edch_endpoint": "https://test-api.edch.ae/v1",
                    "edch_client_id": "test_client",
                    "edch_client_secret": "test_secret_xyz",
                    "dhpo_mailbox_id": "MAILBOX_TEST_001",
                },
                "production": {
                    "edch_endpoint": "https://api.edch.ae/v1",
                    "edch_client_id": "prod_client",
                    "edch_client_secret": "prod_secret_xyz",
                },
            },
            "tenant_mappings": {
                "t-1": {
                    "facility_name": "Dubai Medical Center",
                    "sender_id": "DHA-LIC-00512345",
                    "receiver_ids": {"daman": "REC-DAMAN-001"},
                }
            },
        }
        creds = credentials_from_payload(
            doc, secret_ref="s", environment="TEST", tenant_id="t-1"
        )
        self.assertEqual(creds.auth_mode, "oauth2")
        self.assertEqual(creds.client_id, "test_client")
        self.assertEqual(creds.endpoint, "https://test-api.edch.ae/v1")
        self.assertEqual(creds.mailbox_id, "MAILBOX_TEST_001")
        self.assertEqual(creds.receiver_id_for("DAMAN"), "REC-DAMAN-001")
        self.assertNotIn("test_secret_xyz", repr(creds))
        self.assertNotIn("test_secret_xyz", str(creds.raw))

    def test_multi_facility_selects_matching_sender_id(self):
        doc = {
            "environments": {
                "test": {"username": "shared", "password": "shared-pass"}
            },
            "tenant_mappings": {
                "t-multi": {
                    "facilities": [
                        {
                            "sender_id": "DHA-LIC-A",
                            "username": "user-a",
                            "password": "pass-a",
                        },
                        {
                            "sender_id": "DHA-LIC-B",
                            "username": "user-b",
                            "password": "pass-b",
                        },
                    ]
                }
            },
        }
        creds = credentials_from_payload(
            doc,
            secret_ref="s",
            environment="TEST",
            tenant_id="t-multi",
            sender_id="DHA-LIC-B",
        )
        self.assertEqual(creds.username, "user-b")
        self.assertEqual(creds.sender_id, "DHA-LIC-B")
        self.assertNotIn("pass-b", repr(creds))

    def test_api_key_auth_mode(self):
        creds = credentials_from_payload(
            {"edch_api_key": "k-secret", "mailbox_id": "mb"},
            secret_ref="s",
        )
        self.assertEqual(creds.auth_mode, "api_key")
        self.assertEqual(creds.api_key, "k-secret")
        self.assertNotIn("k-secret", repr(creds))

    def test_shared_secret_name_template(self):
        client = MagicMock()
        client.get_secret_value.return_value = {
            "SecretString": json.dumps(
                {
                    "environments": {
                        "test": {"username": "u", "password": "p-secret"}
                    },
                    "tenant_mappings": {
                        "abc": {"sender_id": "DHA-LIC-1"}
                    },
                }
            )
        }
        with override_settings(
            EDCH_BASE_URL="https://edch.test.local",
            EDCH_ENVIRONMENT="TEST",
            EDCH_USE_LOCAL_CREDENTIALS=False,
            EDCH_LOCAL_CREDENTIALS_JSON="",
            EDCH_SECRET_NAME_TEMPLATE="medexa/{environment}/edch",
            EDCH_CREDENTIAL_CACHE_TTL_SECONDS=60,
        ):
            cfg = get_edch_settings()
            self.assertEqual(cfg.secret_name_for_tenant("abc"), "medexa/test/edch")
            provider = SecretsManagerCredentialProvider(edch_settings=cfg, client=client)
            creds = provider.get_for_tenant("abc")
            self.assertEqual(creds.username, "u")
            self.assertNotIn("p-secret", repr(creds))
            provider.get_for_tenant("abc")
            self.assertEqual(client.get_secret_value.call_count, 1)


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_USE_LOCAL_CREDENTIALS=True,
    EDCH_HEALTH_PATH="",
)
class EdchAuthIntegrationTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="EDCH Test Facility",
            slug="edch-wp42",
            facility_license="DHA-LIC-WP42-001",
        )
        self.creds_json = json.dumps(
            {
                str(self.tenant.id): {
                    "username": "edch-user",
                    "password": "edch-pass-not-for-logs",
                    "mailbox_id": "mailbox-1",
                }
            }
        )

    def _client(self) -> EdchClient:
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            settings = get_edch_settings()
            provider = get_credential_provider(settings)
            return EdchClient(edch_settings=settings, credential_provider=provider)

    def test_authenticate_uses_facility_license_as_sender_id(self):
        client = self._client()
        session = client.authenticate(self.tenant.id)
        self.assertEqual(session.sender_id, "DHA-LIC-WP42-001")
        self.assertEqual(session.username, "edch-user")
        self.assertEqual(session.environment, "TEST")
        self.assertNotIn("edch-pass-not-for-logs", repr(session))
        self.assertNotIn("edch-pass-not-for-logs", str(session))

    def test_get_session_reuses_cached_session(self):
        client = self._client()
        first = client.get_session(self.tenant.id)
        second = client.get_session(self.tenant.id)
        self.assertIs(first, second)

    def test_missing_facility_license_blocked(self):
        self.tenant.facility_license = ""
        self.tenant.save(update_fields=["facility_license"])
        client = self._client()
        with self.assertRaises(EdchSenderIdError) as ctx:
            client.authenticate(self.tenant.id)
        self.assertIn("ECL-VR-052", str(ctx.exception))

    def test_resolve_sender_id(self):
        self.assertEqual(resolve_sender_id(self.tenant.id), "DHA-LIC-WP42-001")

    def test_health_check_without_probe(self):
        client = self._client()
        result = client.health_check(self.tenant.id)
        self.assertTrue(result.ok)
        self.assertEqual(result.sender_id, "DHA-LIC-WP42-001")
        self.assertEqual(result.detail, "credentials_and_sender_id_ok")

    def test_health_check_with_probe(self):
        class _Resp(io.BytesIO):
            status = 200

            def getcode(self):
                return 200

        def fake_urlopen(request, timeout=None):
            # urllib stores custom headers with the header name as given.
            sender = request.headers.get("X-Medexa-Sender-ID") or request.get_header(
                "X-Medexa-Sender-id"
            )
            self.assertEqual(sender, "DHA-LIC-WP42-001")
            return _Resp(b"ok")

        with override_settings(
            EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json,
            EDCH_HEALTH_PATH="/health",
        ):
            settings = get_edch_settings()
            provider = get_credential_provider(settings)
            client = EdchClient(
                edch_settings=settings,
                credential_provider=provider,
                urlopen=fake_urlopen,
            )
            result = client.health_check(self.tenant.id)
            self.assertTrue(result.ok)
            self.assertIn("probe_ok", result.detail)

    def test_health_probe_failure(self):
        def boom(request, timeout=None):
            raise TimeoutError("network")

        with override_settings(
            EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json,
            EDCH_HEALTH_PATH="/health",
        ):
            settings = get_edch_settings()
            provider = get_credential_provider(settings)
            client = EdchClient(
                edch_settings=settings,
                credential_provider=provider,
                urlopen=boom,
            )
            with self.assertRaises(EdchConnectivityError):
                client.health_check(self.tenant.id)

    def test_auth_client_invalidate(self):
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            settings = get_edch_settings()
            auth = EdchAuthClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            a = auth.get_session(self.tenant.id)
            auth.invalidate(self.tenant.id)
            b = auth.get_session(self.tenant.id)
            self.assertIsNot(a, b)

    def test_lld_local_json_and_sender_mismatch(self):
        bundled = json.dumps(
            {
                "environments": {
                    "test": {
                        "username": "edch-user",
                        "password": "edch-pass-not-for-logs",
                        "edch_endpoint": "https://test-api.edch.ae/v1",
                    }
                },
                "tenant_mappings": {
                    str(self.tenant.id): {
                        "facility_name": "WP42 Facility",
                        "sender_id": "DHA-LIC-WP42-001",
                    }
                },
            }
        )
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=bundled):
            settings = get_edch_settings()
            client = EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            session = client.authenticate(self.tenant.id)
            self.assertEqual(session.base_url, "https://test-api.edch.ae/v1")
            self.assertEqual(session.metadata["auth_mode"], "password")
            self.assertNotIn("edch-pass-not-for-logs", repr(session))

        mismatch = json.dumps(
            {
                str(self.tenant.id): {
                    "username": "edch-user",
                    "password": "edch-pass-not-for-logs",
                    "sender_id": "DHA-LIC-OTHER",
                }
            }
        )
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=mismatch):
            settings = get_edch_settings()
            client = EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            with self.assertRaises(EdchSenderIdError):
                client.authenticate(self.tenant.id)
