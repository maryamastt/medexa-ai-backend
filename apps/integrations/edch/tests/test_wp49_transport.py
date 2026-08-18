"""WP-49 — SOAP upload, poll idempotency, webhook HMAC tests."""
from __future__ import annotations

import hashlib
import hmac
import json
from datetime import timedelta
from unittest.mock import MagicMock, patch
from xml.etree import ElementTree as ET

from django.conf import settings as django_settings
from django.test import SimpleTestCase, TestCase, override_settings
from django.urls import reverse
from django.utils import timezone

from apps.accounts.models import Tenant
from apps.common.tenancy import set_tenant_context
from apps.integrations.edch.client_base import EdchClient
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.credentials import get_credential_provider
from apps.integrations.edch.exceptions import (
    EdchClaimSubmissionError,
    EdchConfigurationError,
    EdchTransportError,
    EdchWebhookAuthError,
)
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchCorrelationStatus,
    EdchInboundMessage,
)
from apps.integrations.edch.transport.poller import (
    parse_poll_result,
    poll_new_transactions,
    search_remittances_lookback,
)
from apps.integrations.edch.transport.queues import (
    QUEUE_STATUS_POLL,
    QUEUE_SUBMISSION,
    celery_queue_name,
    enqueue_outbound,
    queue_purpose_for,
)
from apps.integrations.edch.transport.soap_client import (
    HttpResponse,
    SoapEligibilityTransport,
    dispatch_xml,
    enquiry_payload_to_xml,
    redact_soap,
    search_transactions,
    upload_transaction,
)
from apps.integrations.edch.transport.webhooks import handle_webhook


class FakeHttp:
    def __init__(self, responses: list[HttpResponse]):
        self.responses = list(responses)
        self.calls: list[dict] = []

    def post(self, url, *, body, headers, timeout):
        self.calls.append(
            {"url": url, "body": body, "headers": headers, "timeout": timeout}
        )
        if not self.responses:
            raise AssertionError("Unexpected SOAP POST")
        return self.responses.pop(0)


def _ack_xml(file_id="TXN-1"):
    return (
        b'<?xml version="1.0"?>'
        b'<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">'
        b"<soap:Body><UploadTransactionResponse>"
        b"<UploadTransactionResult><FileID>"
        + file_id.encode()
        + b"</FileID></UploadTransactionResult>"
        b"</UploadTransactionResponse></soap:Body></soap:Envelope>"
    )


def _poll_xml(*, file_id, inner_xml: bytes):
    inner = inner_xml.decode("utf-8").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return (
        '<?xml version="1.0"?>'
        '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">'
        "<soap:Body><GetNewTransactionsResponse><GetNewTransactionsResult>"
        f'<File ID="{file_id}"><fileContent>{inner}</fileContent></File>'
        "</GetNewTransactionsResult></GetNewTransactionsResponse></soap:Body>"
        "</soap:Envelope>"
    ).encode("utf-8")


def _poll_xml_id_only(*, file_id):
    return (
        '<?xml version="1.0"?>'
        '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">'
        "<soap:Body><GetNewTransactionsResponse><GetNewTransactionsResult>"
        f'<File ID="{file_id}"/>'
        "</GetNewTransactionsResult></GetNewTransactionsResponse></soap:Body>"
        "</soap:Envelope>"
    ).encode("utf-8")


def _download_xml(*, file_id, inner_xml: bytes):
    inner = inner_xml.decode("utf-8").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return (
        '<?xml version="1.0"?>'
        '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">'
        "<soap:Body><DownloadTransactionResponse><DownloadTransactionResult>"
        f'<File ID="{file_id}"><fileContent>{inner}</fileContent></File>'
        "</DownloadTransactionResult></DownloadTransactionResponse></soap:Body>"
        "</soap:Envelope>"
    ).encode("utf-8")


def _search_xml(*, file_id, inner_xml: bytes):
    inner = inner_xml.decode("utf-8").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return (
        '<?xml version="1.0"?>'
        '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">'
        "<soap:Body><SearchTransactionsResponse><SearchTransactionsResult>"
        f'<File ID="{file_id}"><fileContent>{inner}</fileContent></File>'
        "</SearchTransactionsResult></SearchTransactionsResponse></soap:Body>"
        "</soap:Envelope>"
    ).encode("utf-8")


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_USE_LOCAL_CREDENTIALS=True,
    EDCH_INBOUND_MODE="both",
    EDCH_WEBHOOK_HMAC_SECRET="whsec-test",
    EDCH_SOAP_PATH="eClaimLink.asmx",
)
class SoapUploadTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="WP-49 Facility",
            slug="wp49-edch",
            facility_license="DHA-LIC-WP49",
        )
        set_tenant_context(self.tenant.id)
        self.creds_json = json.dumps(
            {
                str(self.tenant.id): {
                    "username": "edch-user",
                    "password": "edch-pass-not-for-logs",
                }
            }
        )

    def _client(self, http=None) -> EdchClient:
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            settings = get_edch_settings()
            return EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )

    def test_upload_ack_and_correlation(self):
        http = FakeHttp([HttpResponse(200, _ack_xml("TXN-99"))])
        xml = b"<Claim.Submission><Header><SenderID>DHA-LIC-WP49</SenderID></Header></Claim.Submission>"
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            settings = get_edch_settings()
            client = EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            session = client.get_session(self.tenant.id)
            ack = upload_transaction(session, xml, http=http, edch_settings=settings)
        self.assertTrue(ack.ok)
        self.assertEqual(ack.transaction_id, "TXN-99")
        envelope = http.calls[0]["body"].decode("utf-8")
        self.assertIn("edch-pass-not-for-logs", envelope)
        self.assertNotIn("edch-pass-not-for-logs", redact_soap(envelope))
        self.assertNotIn("edch-pass-not-for-logs", repr(ack))
        self.assertEqual(http.calls[0]["headers"]["SOAPAction"], '"http://www.eclaimlink.ae/UploadTransaction"')
        self.assertTrue(http.calls[0]["url"].endswith("eClaimLink.asmx"))

    def test_dispatch_xml_stamps_awaiting_response(self):
        http = FakeHttp([HttpResponse(200, _ack_xml("ACK-1"))])
        xml = b"<Claim.Submission><Claim><ID>CASE-1</ID></Claim></Claim.Submission>"
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            settings = get_edch_settings()
            client = EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            ack = dispatch_xml(
                xml,
                tenant_id=self.tenant.id,
                correlation_id="corr-wp49",
                client=client,
                http=http,
                sign=False,
                skip_brvr=True,
            )
        self.assertEqual(ack.transaction_id, "ACK-1")
        row = EdchCorrelation.objects.get(correlation_id="corr-wp49")
        self.assertEqual(row.status, EdchCorrelationStatus.AWAITING_RESPONSE)
        self.assertEqual(row.ack_transaction_id, "ACK-1")
        self.assertEqual(row.purpose, EdchCorrelationPurpose.CLAIM_SUBMISSION)

    def test_soap_fault_is_transport_error_not_validation(self):
        fault = (
            b'<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">'
            b"<soap:Body><soap:Fault><faultstring>boom</faultstring></soap:Fault>"
            b"</soap:Body></soap:Envelope>"
        )
        http = FakeHttp([HttpResponse(200, fault)])
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            settings = get_edch_settings()
            client = EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            session = client.get_session(self.tenant.id)
            with self.assertRaises(EdchTransportError) as ctx:
                upload_transaction(session, b"<x/>", http=http, edch_settings=settings)
        self.assertNotIsInstance(ctx.exception, EdchClaimSubmissionError)
        self.assertNotIn("edch-pass-not-for-logs", str(ctx.exception))

    def test_eligibility_transport_uploads_xml(self):
        http = FakeHttp([HttpResponse(200, _ack_xml("ELIG-1"))])
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            settings = get_edch_settings()
            client = EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            session = client.get_session(self.tenant.id)
            ack = SoapEligibilityTransport(http=http).send_eligibility(
                session,
                {
                    "Header": {"SenderID": session.sender_id},
                    "CorrelationID": "c-1",
                    "EligibilityRequest": {"MemberID": "MEM-1", "PayerID": "INS-1"},
                },
            )
        self.assertTrue(ack.ok)
        uploaded = http.calls[0]["body"].decode("utf-8")
        self.assertIn("Eligibility.Enquiry", uploaded)
        self.assertIn("MEM-1", uploaded)


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_USE_LOCAL_CREDENTIALS=True,
    EDCH_INBOUND_MODE="both",
    EDCH_WEBHOOK_HMAC_SECRET="whsec-test",
)
class PollAndWebhookTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="WP-49 Inbound",
            slug="wp49-in",
            facility_license="DHA-LIC-WP49",
        )
        set_tenant_context(self.tenant.id)
        self.creds_json = json.dumps(
            {
                str(self.tenant.id): {
                    "username": "edch-user",
                    "password": "edch-pass-not-for-logs",
                }
            }
        )
        self.correlation = EdchCorrelation.objects.create(
            tenant_id=self.tenant.id,
            correlation_id="corr-in-1",
            purpose=EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY,
            status=EdchCorrelationStatus.AWAITING_RESPONSE,
            sender_id="DHA-LIC-WP49",
            receiver_id="INS-1",
            payer_id="INS-1",
        )

    def _client(self):
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            settings = get_edch_settings()
            return EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )

    def test_poll_correlates_and_is_idempotent(self):
        inner = (
            b"<Eligibility.Response><Header><SenderID>DHA-LIC-WP49</SenderID></Header>"
            b"<CorrelationID>corr-in-1</CorrelationID></Eligibility.Response>"
        )
        poll_body = _poll_xml(file_id="FILE-7", inner_xml=inner)
        downloaded = _ack_xml("ok")
        http = FakeHttp(
            [HttpResponse(200, poll_body), HttpResponse(200, downloaded)]
        )
        client = self._client()
        first = poll_new_transactions(
            self.tenant.id, client=client, http=http, mark_downloaded=True
        )
        self.assertEqual(len(first), 1)
        self.assertFalse(first[0].duplicate)
        self.assertEqual(first[0].matched_correlation_id, "corr-in-1")
        self.assertEqual(EdchInboundMessage.objects.count(), 1)

        http2 = FakeHttp([HttpResponse(200, poll_body)])
        second = poll_new_transactions(
            self.tenant.id, client=client, http=http2, mark_downloaded=False
        )
        self.assertTrue(second[0].duplicate)
        self.assertEqual(EdchInboundMessage.objects.count(), 1)

    def test_webhook_hmac_and_duplicate(self):
        body = (
            b"<Eligibility.Response><Header><SenderID>DHA-LIC-WP49</SenderID></Header>"
            b"<CorrelationID>corr-in-1</CorrelationID></Eligibility.Response>"
        )
        sig = hmac.new(b"whsec-test", body, hashlib.sha256).hexdigest()
        first = handle_webhook(
            body,
            signature=f"sha256={sig}",
            sender_id="DHA-LIC-WP49",
            message_id="WH-1",
        )
        self.assertFalse(first.duplicate)
        self.assertEqual(first.matched_correlation_id, "corr-in-1")
        again = handle_webhook(
            body,
            signature=sig,
            sender_id="DHA-LIC-WP49",
            message_id="WH-1",
        )
        self.assertTrue(again.duplicate)
        self.assertEqual(EdchInboundMessage.objects.count(), 1)

    def test_webhook_bad_signature_rejected(self):
        with self.assertRaises(EdchWebhookAuthError):
            handle_webhook(
                b"<x/>",
                signature="deadbeef",
                sender_id="DHA-LIC-WP49",
            )

    def test_webhook_view(self):
        body = (
            b"<Eligibility.Response><Header><SenderID>DHA-LIC-WP49</SenderID></Header>"
            b"<CorrelationID>corr-in-1</CorrelationID></Eligibility.Response>"
        )
        sig = hmac.new(b"whsec-test", body, hashlib.sha256).hexdigest()
        url = reverse("edch-webhook")
        response = self.client.post(
            url,
            data=body,
            content_type="application/xml",
            HTTP_X_EDCH_SIGNATURE=sig,
            HTTP_X_MEDEXA_SENDER_ID="DHA-LIC-WP49",
            HTTP_X_EDCH_MESSAGE_ID="WH-VIEW-1",
        )
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["duplicate"])

    def test_poll_downloads_when_get_new_returns_id_only(self):
        inner = (
            b"<Eligibility.Response><Header><SenderID>DHA-LIC-WP49</SenderID></Header>"
            b"<CorrelationID>corr-in-1</CorrelationID></Eligibility.Response>"
        )
        http = FakeHttp(
            [
                HttpResponse(200, _poll_xml_id_only(file_id="FILE-DL")),
                HttpResponse(200, _download_xml(file_id="FILE-DL", inner_xml=inner)),
                HttpResponse(200, _ack_xml("ok")),
            ]
        )
        client = self._client()
        receipts = poll_new_transactions(
            self.tenant.id, client=client, http=http, mark_downloaded=True
        )
        self.assertEqual(len(receipts), 1)
        self.assertFalse(receipts[0].duplicate)
        self.assertEqual(receipts[0].matched_correlation_id, "corr-in-1")
        actions = [c["headers"]["SOAPAction"] for c in http.calls]
        self.assertEqual(actions[0], '"http://www.eclaimlink.ae/GetNewTransactions"')
        self.assertEqual(actions[1], '"http://www.eclaimlink.ae/DownloadTransaction"')
        self.assertEqual(actions[2], '"http://www.eclaimlink.ae/SetTransactionDownloaded"')
        download_body = http.calls[1]["body"].decode("utf-8")
        self.assertIn("<tem:fileId>FILE-DL</tem:fileId>", download_body)
        self.assertNotIn("edch-pass-not-for-logs", redact_soap(download_body))

    def test_search_remittances_lookback(self):
        inner = (
            b"<Remittance.Advice><Header><SenderID>DHA-LIC-WP49</SenderID></Header>"
            b"<CorrelationID>corr-in-1</CorrelationID></Remittance.Advice>"
        )
        http = FakeHttp(
            [
                HttpResponse(200, _search_xml(file_id="RA-1", inner_xml=inner)),
                HttpResponse(200, _ack_xml("ok")),
            ]
        )
        client = self._client()
        today = timezone.localdate()
        expected_from = (today - timedelta(days=45)).isoformat()
        receipts = search_remittances_lookback(
            self.tenant.id, client=client, http=http, mark_downloaded=True
        )
        self.assertEqual(len(receipts), 1)
        envelope = http.calls[0]["body"].decode("utf-8")
        self.assertEqual(
            http.calls[0]["headers"]["SOAPAction"],
            '"http://www.eclaimlink.ae/SearchTransactions"',
        )
        self.assertIn(f"<tem:fromDate>{expected_from}</tem:fromDate>", envelope)
        self.assertIn(f"<tem:toDate>{today.isoformat()}</tem:toDate>", envelope)
        self.assertIn(
            "<tem:transactionType>Remittance.Advice</tem:transactionType>", envelope
        )
        self.assertNotIn("edch-pass-not-for-logs", redact_soap(envelope))


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_USE_LOCAL_CREDENTIALS=True,
    EDCH_SOAP_PATH="eClaimLink.asmx",
)
class SearchAndQueueTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="WP-49 Queue",
            slug="wp49-q",
            facility_license="DHA-LIC-WP49Q",
        )
        set_tenant_context(self.tenant.id)
        self.creds_json = json.dumps(
            {
                str(self.tenant.id): {
                    "username": "edch-user",
                    "password": "edch-pass-not-for-logs",
                }
            }
        )

    def test_search_transactions_soap_action(self):
        http = FakeHttp([HttpResponse(200, _search_xml(file_id="S-1", inner_xml=b"<x/>"))])
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            settings = get_edch_settings()
            client = EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            session = client.get_session(self.tenant.id)
            search_transactions(
                session,
                from_date="2026-01-01",
                to_date="2026-02-15",
                transaction_id="TX-9",
                http=http,
                edch_settings=settings,
            )
        envelope = http.calls[0]["body"].decode("utf-8")
        self.assertEqual(
            http.calls[0]["headers"]["SOAPAction"],
            '"http://www.eclaimlink.ae/SearchTransactions"',
        )
        self.assertIn("<tem:SearchTransactions>", envelope)
        self.assertIn("<tem:fromDate>2026-01-01</tem:fromDate>", envelope)
        self.assertIn("<tem:transactionId>TX-9</tem:transactionId>", envelope)

    def test_enqueue_celery_uses_submission_queue(self):
        xml = b"<Claim.Submission><Claim><ID>Q1</ID></Claim></Claim.Submission>"
        mock_task = MagicMock()
        with override_settings(
            EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json,
            EDCH_OUTBOUND_QUEUE_MODE="celery",
        ):
            with patch("apps.integrations.tasks.dispatch_outbound_task", mock_task):
                receipt = enqueue_outbound(
                    xml,
                    tenant_id=self.tenant.id,
                    purpose=EdchCorrelationPurpose.CLAIM_SUBMISSION,
                    correlation_id="corr-q1",
                )
        self.assertTrue(receipt.queued)
        self.assertEqual(receipt.mode, "celery")
        self.assertEqual(receipt.queue, QUEUE_SUBMISSION)
        mock_task.apply_async.assert_called_once()
        kwargs = mock_task.apply_async.call_args.kwargs
        self.assertEqual(kwargs["queue"], "edch.submission")
        self.assertEqual(kwargs["kwargs"]["tenant_id"], str(self.tenant.id))
        self.assertNotIn("edch-pass-not-for-logs", str(kwargs))

    def test_enqueue_sqs_sends_purpose_attributes(self):
        xml = b"<Prior.Request><Claim><ID>PR-1</ID></Claim></Prior.Request>"
        fake_sqs = MagicMock()
        fake_sqs.send_message.return_value = {"MessageId": "sqs-1"}
        with override_settings(
            EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json,
            EDCH_OUTBOUND_QUEUE_MODE="sqs",
            EDCH_SQS_SUBMISSION_URL="https://sqs.test/edch-submission",
        ):
            receipt = enqueue_outbound(
                xml,
                tenant_id=self.tenant.id,
                purpose=EdchCorrelationPurpose.PRIOR_REQUEST,
                correlation_id="corr-sqs",
                sqs=fake_sqs,
            )
        self.assertTrue(receipt.queued)
        self.assertEqual(receipt.mode, "sqs")
        self.assertEqual(receipt.message_id, "sqs-1")
        call = fake_sqs.send_message.call_args.kwargs
        self.assertEqual(call["QueueUrl"], "https://sqs.test/edch-submission")
        self.assertEqual(call["MessageAttributes"]["Purpose"]["StringValue"], "Prior.Request")
        self.assertNotIn("edch-pass-not-for-logs", call["MessageBody"])

    def test_enqueue_inline_uploads(self):
        http = FakeHttp([HttpResponse(200, _ack_xml("INL-1"))])
        xml = b"<Claim.Submission><Claim><ID>INL</ID></Claim></Claim.Submission>"
        with override_settings(
            EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json,
            EDCH_OUTBOUND_QUEUE_MODE="inline",
        ):
            settings = get_edch_settings()
            client = EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            receipt = enqueue_outbound(
                xml,
                tenant_id=self.tenant.id,
                purpose=EdchCorrelationPurpose.CLAIM_SUBMISSION,
                correlation_id="corr-inl",
                client=client,
                http=http,
                sign=False,
                skip_brvr=True,
            )
        self.assertFalse(receipt.queued)
        self.assertEqual(receipt.mode, "inline")
        self.assertEqual(receipt.ack.transaction_id, "INL-1")


class ParsePollResultTests(SimpleTestCase):
    def test_file_id_and_content(self):
        inner = b"<Claim.Response><Claim><ID>C1</ID></Claim></Claim.Response>"
        files = parse_poll_result(_poll_xml(file_id="F-9", inner_xml=inner))
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0].file_id, "F-9")
        self.assertFalse(files[0].needs_download)
        root = ET.fromstring(files[0].xml_bytes)
        self.assertEqual(root.tag.split("}")[-1], "Claim.Response")

    def test_id_only_needs_download(self):
        files = parse_poll_result(_poll_xml_id_only(file_id="F-ID"))
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0].file_id, "F-ID")
        self.assertTrue(files[0].needs_download)
        self.assertEqual(files[0].xml_bytes, b"")


class EnquiryXmlTests(SimpleTestCase):
    def test_member_id_projected(self):
        xml = enquiry_payload_to_xml(
            {"CorrelationID": "c", "EligibilityRequest": {"MemberID": "M1"}}
        )
        root = ET.fromstring(xml)
        self.assertEqual(root.findtext("CorrelationID"), "c")
        self.assertEqual(root.findtext("EligibilityRequest/MemberID"), "M1")


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_INBOUND_MODE="nope",
)
class InboundModeSettingsTests(SimpleTestCase):
    def test_invalid_inbound_mode(self):
        with self.assertRaises(EdchConfigurationError):
            get_edch_settings()


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_OUTBOUND_QUEUE_MODE="nope",
)
class OutboundQueueModeSettingsTests(SimpleTestCase):
    def test_invalid_queue_mode(self):
        with self.assertRaises(EdchConfigurationError):
            get_edch_settings()


class QueuePurposeTests(SimpleTestCase):
    def test_per_purpose_mapping(self):
        self.assertEqual(queue_purpose_for("Claim.Submission"), QUEUE_SUBMISSION)
        self.assertEqual(queue_purpose_for("Prior.Request"), QUEUE_SUBMISSION)
        self.assertEqual(queue_purpose_for("Eligibility.Enquiry"), QUEUE_STATUS_POLL)
        self.assertEqual(queue_purpose_for("Remittance.Advice"), "remittance")
        self.assertEqual(celery_queue_name(QUEUE_SUBMISSION), "edch.submission")

    def test_beat_schedule_and_task_routes(self):
        beat = django_settings.CELERY_BEAT_SCHEDULE
        self.assertEqual(beat["edch-poll-transactions"]["task"], "edch.poll_transactions")
        self.assertEqual(
            beat["edch-search-remittances"]["task"], "edch.search_remittances"
        )
        routes = django_settings.CELERY_TASK_ROUTES
        self.assertEqual(routes["edch.submit_claim_submission"]["queue"], "edch.submission")
        self.assertEqual(routes["edch.poll_transactions"]["queue"], "edch.status-poll")
        self.assertEqual(routes["edch.search_remittances"]["queue"], "edch.remittance")
