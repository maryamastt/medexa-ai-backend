from rest_framework import serializers
from .contracts import CHECK_TO_API, RESULT_TO_API, outcome_api
from .models import EligibilityBenefit, EligibilityBypass, EligibilityCheck, EligibilityReview


class EligibilityResultSerializer(serializers.Serializer):
    def to_representation(self, check: EligibilityCheck):
        return {
            "id": str(check.id), "visitId": str(check.visit_id), "outcome": outcome_api(check.outcome),
            "processingStatus": str(check.status).upper(), "readinessScore": check.readiness_score,
            "scoreFactors": check.score_factors, "confidenceScore": check.confidence_score,
            "verificationMethod": check.verification_method, "payerStatedReason": check.payer_stated_reason or None,
            "network": check.network_status, "coverageInForce": {"from": check.effective_from, "to": check.effective_to},
            "deductible": {"amount": check.deductible_aed, "remainingAmount": check.deductible_remaining_aed, "currency": "AED"},
            "authRequired": check.auth_required, "referralRequired": check.referral_required,
            "uncertainFields": check.uncertain_fields, "explanation": check.explanation,
            "advisoryContext": check.advisory_context,
            "checks": [{
                "type": CHECK_TO_API[item.check_type], "result": RESULT_TO_API[item.result],
                "rule": item.rule_text, "evidence": item.evidence,
                "failureReason": item.failure_reason or None,
            } for item in check.items.all()],
            "candidates": [{"id": str(item.id), "reference": item.reference, "label": item.label, "metadata": item.metadata} for item in check.candidates.all()],
            "retry": check.retry_metadata or None, "fhir": check.fhir_projection,
            "requestedAt": check.requested_at, "completedAt": check.completed_at,
        }


class EligibilityOperationSerializer(serializers.Serializer):
    def to_representation(self, operation):
        data = EligibilityResultSerializer(operation.check).data
        data["idempotentReplay"] = operation.idempotent_replay
        return data


class EligibilityBenefitSerializer(serializers.Serializer):
    def to_representation(self, benefit: EligibilityBenefit):
        return {"id": str(benefit.id), "category": benefit.category, "covered": benefit.covered, "copay": {"amount": benefit.copay_aed, "currency": "AED"}, "coinsurancePct": benefit.coinsurance_pct, "limit": {"amount": benefit.limit_aed, "currency": "AED"}, "remaining": {"amount": benefit.remaining_aed, "currency": "AED"}, "note": benefit.note, "sourceReference": benefit.source_reference}


class EligibilityResolveSerializer(serializers.Serializer):
    candidateId = serializers.UUIDField()
    note = serializers.CharField(required=False, allow_blank=True, default="")


class EligibilityBypassRequestSerializer(serializers.Serializer):
    justification = serializers.CharField(min_length=5)


class EligibilityBypassSerializer(serializers.Serializer):
    def to_representation(self, bypass: EligibilityBypass):
        return {"id": str(bypass.id), "visitId": str(bypass.visit_id), "eligibilityCheckId": str(bypass.bypass_check_id), "justification": bypass.justification, "authorizedBy": str(bypass.authorized_by_id), "bypassedAt": bypass.bypassed_at, "reconciledAt": bypass.reconciled_at, "financialDisposition": bypass.financial_disposition or None}


class EligibilityReviewSerializer(serializers.ModelSerializer):
    visitId = serializers.UUIDField(source="visit_id", read_only=True)
    eligibilityCheckId = serializers.UUIDField(source="eligibility_check_id", read_only=True)
    class Meta:
        model = EligibilityReview
        fields = ("id", "visitId", "eligibilityCheckId", "reason", "priority", "status", "decision", "explanation", "reviewer", "resolved_at", "created_at")


class EligibilityReviewResolveSerializer(serializers.Serializer):
    decision = serializers.ChoiceField(choices=("ACCEPT", "OVERRIDE", "ESCALATE", "REJECT"))
    explanation = serializers.CharField(min_length=3)
