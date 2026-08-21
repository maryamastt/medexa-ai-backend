"""
§5.8 wire projections.

The database stays exactly as finalDatabaseStruct.txt §3.3.8 defines it; this
module is where the LLD's storage vocabulary becomes the API Specification's
wire vocabulary. The two documents genuinely disagree in two places and the
resolution lives here rather than in a migration:

  * `reconciliation.status` is `recon_status` in the LLD (Matched · Underpaid ·
    Short-paid · Unmatched) but `PaymentStatus` in the spec (AWAITING ·
    RECONCILED · UNDERPAID · RECONCILIATION_FAILED, §4.10). Those are different
    axes — one is "how did the lines compare", the other is "where is this
    claim in the payment lifecycle". The per-line spec vocabulary matches
    recon_status exactly, so the line statuses pass through and the claim-level
    one is derived.
  * A remittance is one row per settled claim in the LLD (it carries
    claim_submission_id), while §5.8 describes "a remittance typically settles
    many claims at once". The rows are the LLD's; `GET /api/remittances` groups
    them by payment reference to give the payer's-eye view the spec describes.
"""
from __future__ import annotations

from decimal import Decimal

from rest_framework import serializers

from apps.common.api import audit_stamp, codeable, money, screaming
from apps.common.enums import (
    InvestigationStatus,
    ParseStatus,
    ReconStatus,
    VarianceStatus,
)

# §4.4 — the code system a DHA denial code belongs to.
DENIAL_SYSTEM = "DHA-DENIAL"


def _activity_code(remit_line, service_line) -> dict | None:
    """§4.4 CodeableValue for the activity a line settles."""
    if service_line is not None:
        return codeable(
            service_line.code_system or "CPT",
            str(service_line.code_id or ""),
            display=getattr(service_line.code, "description", "") or "",
        )
    if remit_line is not None:
        return codeable("DHA-SERVICE", remit_line.code or "")
    return None


def payment_status_for(reconciliation) -> str:
    """The §4.10 PaymentStatus axis, derived from the rollup.

    "`status` is RECONCILED only when every line is MATCHED" (§5.8).
    """
    remittance = reconciliation.remittance
    if remittance is not None and remittance.parse_status != ParseStatus.PARSED:
        return "RECONCILIATION_FAILED"
    if reconciliation.investigation_status == InvestigationStatus.OPEN:
        return "RECONCILIATION_FAILED"
    if reconciliation.status == ReconStatus.UNMATCHED:
        return "RECONCILIATION_FAILED"
    if reconciliation.status in (ReconStatus.UNDERPAID, ReconStatus.SHORT_PAID):
        return "UNDERPAID"
    if reconciliation.posted_at:
        return "RECONCILED"
    return "AWAITING"


def variance_status_for(variance) -> str:
    """The §5.8 filter[status] vocabulary, projected from the stored lifecycle.

    ROUTED_TO_APPEAL is a routing fact carried by `routed_to_appeal`, not a
    fifth value of variance.status — variance.status stays the dispute
    lifecycle whose partial unique index enforces WP-84's duplicate-flag rule.
    """
    if variance.status == VarianceStatus.RECOVERED:
        return "RECOVERED"
    if variance.status == VarianceStatus.WRITTEN_OFF:
        return "WRITTEN_OFF"
    if variance.routed_to_appeal:
        return "ROUTED_TO_APPEAL"
    return "UNDER_INVESTIGATION"


class ReconciliationLineSerializer(serializers.Serializer):
    """§5.8 ReconciliationLine.

    Built from remit_line rows plus the submitted service lines the ERA never
    mentioned — the spec's UNMATCHED covers both directions ("an ERA line with
    no submitted counterpart, or a submitted line the ERA never mentions"),
    and only reporting the first would hide unpaid activity.
    """

    def to_representation(self, item):
        remit_line, service_line = item
        billed = remit_line.net_aed if remit_line else service_line.requested_amount_aed
        paid = remit_line.payment_amount_aed if remit_line else Decimal("0")
        denial = getattr(remit_line, "denial_code", None) if remit_line else None
        return {
            "id": str(remit_line.id if remit_line else service_line.id),
            "serviceLineId": str(service_line.id) if service_line else None,
            "remitLineId": str(remit_line.id) if remit_line else None,
            "activityCode": _activity_code(remit_line, service_line),
            "billed": money(billed),
            "paid": money(paid),
            "variance": money(Decimal(str(billed)) - Decimal(str(paid))),
            "status": screaming(remit_line.status) if remit_line else "UNMATCHED",
            "denialCode": codeable(
                DENIAL_SYSTEM,
                denial.code if denial else "",
                display=getattr(denial, "description", "") or "",
            ),
            "denialReason": (remit_line.adjustment_reason if remit_line else None),
            "routedToAppeal": bool(
                remit_line and remit_line.variances.filter(routed_to_appeal=True).exists()
            ),
        }


class ReconciliationSerializer(serializers.Serializer):
    """§5.8 The Reconciliation schema."""

    def to_representation(self, recon):
        remittance = recon.remittance
        remit_lines = list(remittance.lines.select_related("service_line", "denial_code")) if remittance else []
        paired = [(ln, ln.service_line) for ln in remit_lines]

        # Submitted activities with no ERA line at all — WP-86's missing side.
        from apps.claims.models import ServiceLine

        settled_ids = {ln.service_line_id for ln in remit_lines if ln.service_line_id}
        for sl in ServiceLine.objects.filter(case=recon.case).exclude(id__in=settled_ids).select_related("code"):
            paired.append((None, sl))

        return {
            "id": str(recon.id),
            "caseId": recon.case.case_ref,
            "status": payment_status_for(recon),
            "remittanceId": str(remittance.id) if remittance else None,
            # Derived from the lines, never computed independently, so the
            # rollup and the line detail cannot disagree (§5.8).
            "totalBilled": money(recon.billed_aed),
            "totalPaid": money(recon.paid_aed),
            "totalVariance": money(recon.variance_aed),
            "lines": ReconciliationLineSerializer(paired, many=True).data,
            "paymentReference": remittance.payment_reference if remittance else None,
            "settlementDate": remittance.date_settlement if remittance else None,
            "postedAt": recon.posted_at,
            "audit": audit_stamp(recon),
        }


class VarianceSerializer(serializers.Serializer):
    """§5.8 Variance, as listed by GET /api/variances."""

    def to_representation(self, variance):
        recon = variance.reconciliation
        remittance = recon.remittance
        denial = variance.denial_code
        return {
            "id": str(variance.id),
            "caseId": recon.case.case_ref,
            "reconciliationId": str(recon.id),
            "status": variance_status_for(variance),
            "lineStatus": screaming(variance.remit_line.status) if variance.remit_line_id else "UNMATCHED",
            "reasonCode": screaming(variance.reason_code),
            "amount": money(variance.amount_aed),
            "resolvedAmount": money(variance.resolved_aed) if variance.resolved_aed is not None else None,
            "payerId": str(recon.payer_id) if recon.payer_id else None,
            "denialCode": codeable(
                DENIAL_SYSTEM,
                denial.code if denial else "",
                display=getattr(denial, "description", "") or "",
            ),
            "reason": variance.reason,
            "settlementDate": remittance.date_settlement if remittance else None,
            "assigneeId": str(variance.owner_id) if variance.owner_id else None,
            "dueAt": variance.due_at,
            "appealId": str(variance.appeal_id) if variance.appeal_id else None,
            "audit": audit_stamp(variance),
        }


class RemittanceLineSerializer(serializers.Serializer):
    def to_representation(self, line):
        denial = line.denial_code
        return {
            "id": str(line.id),
            "activityId": line.activity_id,
            "activityCode": codeable("DHA-SERVICE", line.code or ""),
            "billed": money(line.net_aed),
            "paid": money(line.payment_amount_aed),
            "status": screaming(line.status),
            "denialCode": codeable(
                DENIAL_SYSTEM,
                denial.code if denial else "",
                display=getattr(denial, "description", "") or "",
            ),
            "serviceLineId": str(line.service_line_id) if line.service_line_id else None,
        }


class RemittanceSerializer(serializers.Serializer):
    """§5.8 Remittance — the payer's-eye view.

    Instances are the *group* of LLD remittance rows sharing one payment
    reference, so `claimCount` and `totalPaid` describe the batch the payer
    actually sent rather than a single claim's slice of it.
    """

    def to_representation(self, group):
        rows = list(group)
        head = rows[0]
        lines = [ln for row in rows for ln in row.lines.select_related("denial_code")]
        return {
            "id": str(head.id),
            "payer": {
                "id": str(head.claim_submission.payer_id),
                "code": head.claim_submission.payer.payer_code,
                "name": head.claim_submission.payer.name,
            },
            "paymentReference": head.payment_reference,
            "transactionReference": head.transaction_reference,
            "settlementDate": head.date_settlement,
            "totalPaid": money(sum((ln.payment_amount_aed for ln in lines), Decimal("0"))),
            "claimCount": len(rows),
            "status": screaming(head.parse_status),
            "lines": RemittanceLineSerializer(lines, many=True).data,
            "receivedAt": head.received_at,
        }


class IngestRequestSerializer(serializers.Serializer):
    """§5.8 POST /api/remittances/ingest request body."""

    payload = serializers.CharField(help_text="base64-encoded Remittance.Advice XML, or a JSON ERA body")
    source = serializers.ChoiceField(choices=["MANUAL", "REPLAY"], default="MANUAL")
    note = serializers.CharField(required=False, allow_blank=True, default="")

    def validate_payload(self, value):
        """Decode here so a malformed body is a 400 against the `payload` field.

        Left to the view it surfaced as a 422 DOMAIN_RULE_VIOLATION, which says
        the request was understood and refused by a business rule — the opposite
        of what happened (§3.12).
        """
        from apps.reconciliation.tasks import decode_era_payload

        try:
            return decode_era_payload(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc)) from exc


class ResolveVarianceRequestSerializer(serializers.Serializer):
    """§5.8 POST /api/variances/{varianceId}/resolve request body."""

    action = serializers.ChoiceField(choices=["ROUTE_TO_APPEAL", "WRITE_OFF", "OPEN_INVESTIGATION"])
    reason = serializers.CharField(required=False, allow_blank=True, default="")
    assignee_id = serializers.UUIDField(required=False, allow_null=True)

    def validate(self, attrs):
        # "Mandatory on WRITE_OFF — abandoning recoverable revenue must be an
        # explicit, attributable decision" (§5.8).
        if attrs["action"] == "WRITE_OFF" and not (attrs.get("reason") or "").strip():
            raise serializers.ValidationError({"reason": "required on WRITE_OFF"})
        return attrs
