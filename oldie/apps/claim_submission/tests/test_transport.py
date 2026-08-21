"""
WP-75/76 — mock EDCH/DHPO transport tests.

`apps/claim_submission/transport.py` mocks the outbound `UploadTransaction`
operation (WP-75, LLD §8.6 p.93) and the combined inbound
`GetNewTransactions`/`DownloadTransaction`/`SetTransactionDownloaded`
operations (WP-76, LLD §8.5 p.93) — see the module docstring for why there
is no live EDCH/DHPO connection in this environment.
"""
from __future__ import annotations

from django.test import SimpleTestCase

from apps.claim_submission.transport import poll_acknowledgement, poll_rejection, upload_transaction


class UploadTransactionTests(SimpleTestCase):
    def test_accepts_and_mints_a_unique_reference(self):
        result_a = upload_transaction("<Claim.Submission>A</Claim.Submission>")
        result_b = upload_transaction("<Claim.Submission>A</Claim.Submission>")

        self.assertTrue(result_a.accepted)
        self.assertTrue(result_a.transaction_reference)
        # Unlike WP-74's signature (deterministic per payload), every
        # transmission attempt gets its own DHPO transaction reference —
        # even resending byte-identical XML is a new transaction.
        self.assertNotEqual(result_a.transaction_reference, result_b.transaction_reference)

    def test_rejects_empty_payload(self):
        with self.assertRaises(ValueError):
            upload_transaction("")


class PollAcknowledgementTests(SimpleTestCase):
    def test_returns_a_clean_acknowledgement_matching_the_fixture_shape(self):
        """Field-for-field match with `Clean Acknowledgement (Triggers
        Acknowledged state).json` (Downloads) — transactionReference,
        status, timestamp, errors."""
        result = poll_acknowledgement("some-eclaim-payload-id")

        self.assertTrue(result.transaction_reference)
        self.assertEqual(result.status, "Acknowledged")
        self.assertIsNotNone(result.timestamp)
        self.assertEqual(result.errors, [])

    def test_mints_a_fresh_reference_each_call(self):
        result_a = poll_acknowledgement("payload-1")
        result_b = poll_acknowledgement("payload-1")

        self.assertNotEqual(result_a.transaction_reference, result_b.transaction_reference)

    def test_rejects_a_missing_transport_handle(self):
        with self.assertRaises(ValueError):
            poll_acknowledgement("")


class PollRejectionTests(SimpleTestCase):
    def test_returns_a_rejection_matching_the_fixture_shape(self):
        """Field-for-field match with `Failed-Upload Rejection (Triggers
        Rejected state & Correction Loop).json` (Downloads)."""
        result = poll_rejection("some-eclaim-payload-id")

        self.assertTrue(result.transaction_reference)
        self.assertEqual(result.status, "Rejected")
        self.assertIsNotNone(result.timestamp)
        self.assertEqual(len(result.errors), 1)
        error = result.errors[0]
        self.assertEqual(error.rule_id, "ECL-VR-014")
        self.assertEqual(error.object, "Claim")
        self.assertEqual(error.element, "Gross")
        self.assertTrue(error.message)
        self.assertTrue(error.suggested_fix)

    def test_rejects_a_missing_transport_handle(self):
        with self.assertRaises(ValueError):
            poll_rejection("")
