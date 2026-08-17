"""WP-51 — EDCH retry classification, DLQ, and task failure handler tests."""
from __future__ import annotations

from unittest.mock import MagicMock

from django.test import SimpleTestCase, override_settings

from apps.integrations.edch.exceptions import (
    EdchAuthError,
    EdchConnectivityError,
    EdchInboundError,
    EdchTransportError,
    EdchWebhookAuthError,
)
from apps.integrations.edch.retry.dlq import (
    build_dlq_envelope,
    publish_to_dlq,
)
from apps.integrations.edch.retry.handler import handle_edch_task_failure
from apps.integrations.edch.retry.policy import (
    TERMINAL,
    TRANSIENT,
    backoff_seconds,
    classify_edch_error,
    is_transient,
    retry_settings,
)


class RetryPolicyTests(SimpleTestCase):
    def test_connectivity_is_transient(self):
        self.assertEqual(classify_edch_error(EdchConnectivityError("timeout")), TRANSIENT)
        self.assertTrue(is_transient(EdchTransportError("503 upstream")))

    def test_auth_and_inbound_are_terminal(self):
        self.assertEqual(classify_edch_error(EdchAuthError("401")), TERMINAL)
        self.assertEqual(classify_edch_error(EdchInboundError("bad correlation")), TERMINAL)
        self.assertEqual(
            classify_edch_error(EdchWebhookAuthError("bad hmac")), TERMINAL
        )

    @override_settings(
        EDCH_RETRY_MAX_ATTEMPTS=5,
        EDCH_RETRY_BASE_DELAY_SECONDS=2,
        EDCH_RETRY_MAX_DELAY_SECONDS=100,
    )
    def test_backoff_grows_with_attempt(self):
        cfg = retry_settings()
        self.assertEqual(cfg["max_attempts"], 5)
        first = backoff_seconds(0, base=2, max_delay=100)
        second = backoff_seconds(2, base=2, max_delay=100)
        self.assertGreater(second, first)


class DlqPublishTests(SimpleTestCase):
    @override_settings(EDCH_DLQ_MODE="log", EDCH_DLQ_ALERT_ENABLED=True)
    def test_log_mode_emits_edch_task_failed(self):
        captured = []

        def _handler(sender, event, **kwargs):
            captured.append(event)

        from apps.integrations.edch.events import EDCH_TASK_FAILED, edch_domain_event

        edch_domain_event.connect(_handler)
        try:
            envelope = build_dlq_envelope(
                task_name="edch.poll_transactions",
                task_id="task-1",
                exc=EdchAuthError("401"),
                retries=5,
                tenant_id="tenant-1",
                correlation_id="corr-1",
            )
            message_id = publish_to_dlq(envelope)
        finally:
            edch_domain_event.disconnect(_handler)
        self.assertIsNone(message_id)
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["eventType"], EDCH_TASK_FAILED)
        self.assertEqual(captured[0]["tenantId"], "tenant-1")
        self.assertNotIn("MEM-SECRET", str(captured[0]))

    @override_settings(
        EDCH_DLQ_MODE="sqs",
        EDCH_SQS_DLQ_URL="https://sqs.example/dlq",
        EDCH_DLQ_ALERT_ENABLED=False,
    )
    def test_sqs_mode_sends_phi_safe_body(self):
        sqs = MagicMock()
        sqs.send_message.return_value = {"MessageId": "msg-99"}
        envelope = build_dlq_envelope(
            task_name="edch.dispatch_outbound",
            task_id="task-2",
            exc=EdchTransportError("504"),
            retries=5,
            context={"purpose": "Claim.Submission", "xml_b64": "PHI-MUST-NOT-APPEAR"},
        )
        message_id = publish_to_dlq(envelope, sqs=sqs)
        self.assertEqual(message_id, "msg-99")
        body = sqs.send_message.call_args.kwargs["MessageBody"]
        self.assertIn("Claim.Submission", body)
        self.assertNotIn("PHI-MUST-NOT-APPEAR", body)
        self.assertNotIn("xml_b64", body)


class TaskFailureHandlerTests(SimpleTestCase):
    @override_settings(EDCH_RETRY_MAX_ATTEMPTS=5)
    def test_transient_failure_schedules_retry(self):
        task = MagicMock()
        task.name = "edch.poll_transactions"
        task.request.retries = 0
        task.request.id = "celery-id-1"
        retry_exc = Exception("retry scheduled")
        task.retry.side_effect = retry_exc
        with self.assertRaises(Exception) as ctx:
            handle_edch_task_failure(
                task,
                EdchConnectivityError("timeout"),
                task_name="edch.poll_transactions",
            )
        self.assertIs(ctx.exception, retry_exc)
        task.retry.assert_called_once()

    @override_settings(EDCH_RETRY_MAX_ATTEMPTS=1, EDCH_DLQ_ALERT_ENABLED=False)
    def test_terminal_failure_routes_to_dlq(self):
        task = MagicMock()
        task.name = "edch.process_inbound"
        task.request.retries = 0
        task.request.id = "celery-id-2"
        with self.assertRaises(EdchInboundError):
            handle_edch_task_failure(
                task,
                EdchInboundError("bad correlation"),
                task_name="edch.process_inbound",
                tenant_id="tenant-2",
            )
        task.retry.assert_not_called()

    @override_settings(EDCH_RETRY_MAX_ATTEMPTS=2, EDCH_DLQ_ALERT_ENABLED=False)
    def test_exhausted_retries_routes_to_dlq(self):
        task = MagicMock()
        task.name = "edch.poll_transactions"
        task.request.retries = 2
        task.request.id = "celery-id-3"
        with self.assertRaises(EdchTransportError):
            handle_edch_task_failure(
                task,
                EdchTransportError("503"),
                task_name="edch.poll_transactions",
            )
        task.retry.assert_not_called()
