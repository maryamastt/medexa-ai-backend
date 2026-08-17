"""WP-50 — PKI / KMS digital signature tests."""
from __future__ import annotations

from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from xml.etree import ElementTree as ET

from unittest.mock import MagicMock

from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import Tenant
from apps.common.enums import EncounterType
from apps.integrations.edch.client_base import EdchClient
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.exceptions import EdchConfigurationError, EdchSigningError
from apps.integrations.edch.signing.certificate_registry import (
    identities_nearing_expiry,
    upsert_signing_identity,
)
from apps.integrations.edch.signing.kms_client import (
    KmsDigestSigner,
    LocalRsaSigner,
    generate_local_rsa_key,
    get_signer,
)
from apps.integrations.edch.signing.pki import sign_xml, verify_xml
from apps.integrations.edch.xml.claim_submission_builder import build_claim_submission_xml


def _unsigned_xml(*, sender_id="DHA-LIC-PKI"):
    today = timezone.localdate()
    return build_claim_submission_xml(
        sender_id=sender_id,
        receiver_id="INS-1",
        payer_id="INS-1",
        provider_id=sender_id,
        claim_id="CASE-PKI-1",
        member_id="MEM-1",
        emirates_id="784-1990-1234567-1",
        disposition_flag="TEST",
        transaction_date=today,
        encounter_type=EncounterType.OUTPATIENT,
        encounter_start=today,
        encounter_end=None,
        facility_id="FAC-1",
        diagnoses=[{"type": "Principal", "code": "J02.9"}],
        activities=[
            {
                "id": "1",
                "start": today,
                "code": "99213",
                "quantity": Decimal("1"),
                "net": Decimal("150.00"),
                "clinician": "DR-1",
            }
        ],
        gross=Decimal("150.00"),
        patient_share=Decimal("0.00"),
        net=Decimal("150.00"),
    ).xml_bytes


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_SIGNING_MODE="local",
    EDCH_USE_LOCAL_CREDENTIALS=False,
    EDCH_LOCAL_CREDENTIALS_JSON="",
)
class PkiSigningTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="PKI Facility",
            slug="wp50-pki",
            facility_license="DHA-LIC-PKI",
        )
        self.key = generate_local_rsa_key()
        self.signer = LocalRsaSigner()
        self.signer.add_key("local:wp50", self.key)
        upsert_signing_identity(
            self.tenant,
            kms_key_arn="local:wp50",
            certificate_cn="PKI:cn=provider-org-001",
            expires_at=timezone.localdate() + timedelta(days=365),
        )

    def test_sign_and_verify_roundtrip(self):
        unsigned = _unsigned_xml()
        signed = sign_xml(unsigned, tenant_id=self.tenant.id, signer=self.signer)
        self.assertEqual(signed.signed_by, "medexa")
        self.assertEqual(signed.certificate_cn, "PKI:cn=provider-org-001")
        root = ET.fromstring(signed.xml_bytes)
        ds = root.find("DigitalSignature")
        self.assertIsNotNone(ds)
        self.assertEqual(ds.findtext("Algorithm"), "sha256")
        self.assertEqual(ds.findtext("PKI"), "PKI:cn=provider-org-001")
        self.assertTrue(ds.findtext("Value"))
        self.assertTrue(
            verify_xml(signed.xml_bytes, tenant_id=self.tenant.id, signer=self.signer)
        )
        self.assertNotIn("BEGIN", repr(signed))
        self.assertNotIn("PRIVATE", repr(self.signer))

        client = EdchClient()
        via_client = client.sign_xml(
            unsigned, tenant_id=self.tenant.id, signer=self.signer
        )
        self.assertTrue(
            client.verify_xml(
                via_client.xml_bytes, tenant_id=self.tenant.id, signer=self.signer
            )
        )

    def test_tampered_payload_fails_verify(self):
        signed = sign_xml(_unsigned_xml(), tenant_id=self.tenant.id, signer=self.signer)
        tampered = signed.xml_bytes.replace(b"150.00", b"999.00", 1)
        self.assertFalse(
            verify_xml(tampered, tenant_id=self.tenant.id, signer=self.signer)
        )

    def test_expired_certificate_blocked(self):
        upsert_signing_identity(
            self.tenant,
            kms_key_arn="local:wp50",
            certificate_cn="PKI:cn=expired",
            expires_at=timezone.localdate() - timedelta(days=1),
        )
        with self.assertRaises(EdchSigningError):
            sign_xml(_unsigned_xml(), tenant_id=self.tenant.id, signer=self.signer)

    def test_wrong_facility_sender_rejected(self):
        other = Tenant.objects.create(
            name="Other",
            slug="wp50-other",
            facility_license="DHA-LIC-OTHER",
            kms_key_arn="local:other",
        )
        upsert_signing_identity(
            other,
            kms_key_arn="local:other",
            certificate_cn="PKI:cn=other",
            expires_at=timezone.localdate() + timedelta(days=30),
        )
        with self.assertRaises(EdchSigningError):
            sign_xml(
                _unsigned_xml(sender_id="DHA-LIC-PKI"),
                tenant_id=other.id,
                signer=self.signer,
            )

    def test_wrong_key_fails_verify(self):
        signed = sign_xml(
            _unsigned_xml(), tenant_id=self.tenant.id, signer=self.signer
        )
        other_key = generate_local_rsa_key()
        other_signer = LocalRsaSigner()
        other_signer.add_key("local:wp50", other_key)
        self.assertFalse(
            verify_xml(signed.xml_bytes, tenant_id=self.tenant.id, signer=other_signer)
        )

    def test_private_pem_rejected_on_upsert(self):
        with self.assertRaises(EdchSigningError):
            upsert_signing_identity(
                self.tenant,
                kms_key_arn="local:wp50",
                certificate_cn="PKI:cn=bad",
                certificate_pem="-----BEGIN PRIVATE KEY-----\nAAAA\n",
            )

    def test_expiry_alarm(self):
        upsert_signing_identity(
            self.tenant,
            kms_key_arn="local:wp50",
            certificate_cn="PKI:cn=soon",
            expires_at=timezone.localdate() + timedelta(days=5),
        )
        alarms = identities_nearing_expiry()
        self.assertTrue(any(i.sender_id == "DHA-LIC-PKI" for i in alarms))

    def test_signing_audit_records_digest_and_key_id(self):
        from apps.audit.models import AuditEvent
        from apps.common.enums import AuditAction

        unsigned = _unsigned_xml()
        signed = sign_xml(unsigned, tenant_id=self.tenant.id, signer=self.signer)
        row = (
            AuditEvent.objects.filter(
                tenant=self.tenant, action=AuditAction.PKI_SIGNED
            )
            .order_by("-created_at")
            .first()
        )
        self.assertIsNotNone(row)
        self.assertIn(signed.digest_hex, row.detail)
        self.assertIn(signed.key_id, row.detail)
        self.assertNotIn("PRIVATE", row.detail)
        self.assertNotIn("BEGIN", row.detail)

    def test_dispatch_auto_signs_unsigned_xml(self):
        from unittest.mock import MagicMock, patch

        from apps.integrations.edch.transport.soap_client import TransportAck, dispatch_xml

        captured = []

        def fake_upload(session, body, **kwargs):
            captured.append(body)
            return TransportAck(
                ok=True,
                transaction_id="TXN-SIGN",
                operation="UploadTransaction",
                http_status=200,
            )

        session = type(
            "S",
            (),
            {"tenant_id": str(self.tenant.id), "sender_id": "DHA-LIC-PKI"},
        )()
        client = MagicMock()
        client.get_session.return_value = session
        client.settings = get_edch_settings()
        with (
            patch(
                "apps.integrations.edch.signing.pki.get_signer",
                return_value=self.signer,
            ),
            patch(
                "apps.integrations.edch.transport.soap_client.upload_transaction",
                side_effect=fake_upload,
            ),
        ):
            dispatch_xml(
                _unsigned_xml(),
                tenant_id=self.tenant.id,
                client=client,
                sign=True,
                skip_brvr=True,
            )
        self.assertEqual(len(captured), 1)
        root = ET.fromstring(captured[0])
        self.assertIsNotNone(root.find("DigitalSignature"))
        self.assertEqual(root.findtext("DigitalSignature/Algorithm"), "sha256")


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_SIGNING_MODE="edch_signs",
)
class EdchSignsModeTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="EDCH Signs",
            slug="wp50-edch-signs",
            facility_license="DHA-LIC-PKI",
            kms_key_arn="arn:aws:kms:me-central-1:1:key/abc",
        )
        upsert_signing_identity(
            self.tenant,
            kms_key_arn="arn:aws:kms:me-central-1:1:key/abc",
            certificate_cn="PKI:cn=edch-held",
            expires_at=timezone.localdate() + timedelta(days=90),
        )

    def test_medexa_does_not_attach_signature(self):
        unsigned = _unsigned_xml()
        result = sign_xml(unsigned, tenant_id=self.tenant.id)
        self.assertEqual(result.signed_by, "edch")
        self.assertEqual(result.signature_ref, "edch-custody")
        self.assertIsNone(ET.fromstring(result.xml_bytes).find("DigitalSignature"))
        with self.assertRaises(EdchSigningError):
            get_signer()


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_SIGNING_MODE="kms",
)
class KmsDigestSignerTests(SimpleTestCase):
    def test_sign_sends_prehashed_digest(self):
        client = MagicMock()
        client.sign.return_value = {"Signature": b"sig-bytes"}
        client.verify.return_value = {"SignatureValid": True}
        signer = KmsDigestSigner(
            client=client, algorithm="RSASSA_PKCS1_V1_5_SHA_256"
        )
        digest = b"x" * 32
        self.assertEqual(signer.sign_digest("arn:aws:kms:key/1", digest), b"sig-bytes")
        kwargs = client.sign.call_args.kwargs
        self.assertEqual(kwargs["MessageType"], "DIGEST")
        self.assertEqual(kwargs["Message"], digest)
        self.assertEqual(kwargs["KeyId"], "arn:aws:kms:key/1")
        self.assertTrue(signer.verify_digest("arn:aws:kms:key/1", digest, b"sig-bytes"))

    def test_wrong_digest_length_rejected(self):
        signer = KmsDigestSigner(
            client=MagicMock(), algorithm="RSASSA_PKCS1_V1_5_SHA_256"
        )
        with self.assertRaises(EdchSigningError):
            signer.sign_digest("arn:aws:kms:key/1", b"short")


@override_settings(
    EDCH_BASE_URL="https://edch.prod.local",
    EDCH_ENVIRONMENT="PRODUCTION",
    EDCH_SIGNING_MODE="local",
    EDCH_USE_LOCAL_CREDENTIALS=False,
    EDCH_LOCAL_CREDENTIALS_JSON="",
)
class ProductionLocalSigningForbiddenTests(SimpleTestCase):
    def test_local_mode_blocked_in_production(self):
        with self.assertRaises(EdchConfigurationError):
            get_edch_settings()


class MockPkiSeedTests(TestCase):
    def test_directory_signer_roundtrip_without_kms(self):
        import tempfile

        from django.core.management import call_command

        from apps.integrations.edch.signing.local_keys import DEMO_FACILITY_LICENSE
        from apps.integrations.edch.signing.pki import sign_xml, verify_xml

        with tempfile.TemporaryDirectory() as tmp:
            with override_settings(
                EDCH_BASE_URL="https://edch.test.local",
                EDCH_ENVIRONMENT="TEST",
                EDCH_SIGNING_MODE="local",
                EDCH_LOCAL_SIGNING_KEYS_DIR=tmp,
                EDCH_USE_LOCAL_CREDENTIALS=False,
                EDCH_LOCAL_CREDENTIALS_JSON="",
            ):
                call_command("seed_edch_mock_pki", "--create-demo")
                tenant = Tenant.objects.get(slug="edch-mock")
                self.assertEqual(tenant.facility_license, DEMO_FACILITY_LICENSE)
                self.assertEqual(tenant.kms_key_arn, "local:edch-mock")
                meta = tenant.settings["edch_signing"]
                self.assertIn("BEGIN CERTIFICATE", meta["certificate_pem"])
                self.assertNotIn("PRIVATE KEY", meta["certificate_pem"])
                self.assertNotIn("PRIVATE KEY", repr(tenant.settings))
                unsigned = _unsigned_xml(sender_id=DEMO_FACILITY_LICENSE)
                signed = sign_xml(unsigned, tenant_id=tenant.id)
                self.assertEqual(signed.signed_by, "medexa")
                self.assertTrue(verify_xml(signed.xml_bytes, tenant_id=tenant.id))
                self.assertTrue((Path(tmp) / "edch-mock.key.pem").exists())
