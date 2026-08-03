from django.utils import timezone
from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.agents.models import Agent, AgentDecision, AgentRun
from apps.audit.services import log_event
from apps.claims.models import Claim, ClaimStatusHistory
from apps.common.nesting import NestedViewMixin, get_profile, require_parent
from apps.eligibility.models import EligibilityCheck
from apps.preauth.services import upsert_eligibility_inbox_item
from apps.rules.citations import persist_rule_citations, rule_ids_for_run
from apps.rules.evaluation import evaluate_rules
from apps.rules.models import Rule
from apps.rules.services import rules_for_step


class EligibilityCheckSerializer(serializers.ModelSerializer):
    cited_rule_ids = serializers.SerializerMethodField()

    class Meta:
        model = EligibilityCheck
        fields = (
            "id",
            "claim",
            "coverage",
            "agent_run",
            "result",
            "confidence_score",
            "missing_information",
            "cited_rule_ids",
            "explanation",
            "checked_at",
        )
        read_only_fields = ("claim",)

    def get_cited_rule_ids(self, obj):
        return rule_ids_for_run(obj.agent_run)


def _map_eligibility_outcome(claim, evaluation) -> tuple:
    """Return result, confidence, missing, explanation, cited from evaluation + coverage fallback."""
    coverage = claim.coverage
    missing: list = []
    failed = evaluation.failed
    cited = [i.rule_id for i in failed] or [i.rule_id for i in evaluation.evaluated]

    coverage_block_fail = any(
        (not i.passed)
        and i.action == Rule.Action.BLOCK
        and (
            "coverage_status" in i.evidence
            or "coverage_present" in i.evidence
            or "coverage" in i.message.lower()
        )
        for i in failed
    )

    if evaluation.has_block_failure:
        if coverage_block_fail or (
            coverage is not None and coverage.status != coverage.Status.ACTIVE
        ):
            result = EligibilityCheck.Result.NOT_ELIGIBLE
            confidence = 0.9
        else:
            result = EligibilityCheck.Result.NEEDS_REVIEW
            confidence = 0.55
        parts = [f.message for f in failed[:3]]
        explanation = (
            f"Rule evaluation failed (risk={evaluation.total_risk_score}). "
            + " ".join(parts)
        )
        missing.extend(evaluation.missing_documents)
        if coverage is None:
            missing.append("coverage")
        return result, confidence, missing, explanation, cited

    if failed:
        # FLAG/WARN only
        explanation = (
            f"Eligibility passed with warnings (risk={evaluation.total_risk_score}). "
            + " ".join(f.message for f in failed[:3])
        )
        return (
            EligibilityCheck.Result.ELIGIBLE,
            max(0.6, 0.95 - 0.05 * len(failed)),
            evaluation.missing_documents,
            explanation,
            cited,
        )

    # No rule failures — fallback coverage check if no rules evaluated
    if not evaluation.evaluated:
        if coverage is None:
            return (
                EligibilityCheck.Result.NEEDS_REVIEW,
                0.4,
                ["coverage"],
                "No coverage linked to claim; no eligibility rules evaluated.",
                [],
            )
        if coverage.status != coverage.Status.ACTIVE:
            return (
                EligibilityCheck.Result.NOT_ELIGIBLE,
                0.95,
                [],
                f"Coverage status is {coverage.status}.",
                [],
            )
        return (
            EligibilityCheck.Result.ELIGIBLE,
            0.9,
            [],
            "Coverage active; no eligibility rules failed.",
            [],
        )

    return (
        EligibilityCheck.Result.ELIGIBLE,
        0.9,
        [],
        f"All {len(evaluation.evaluated)} eligibility rule(s) passed "
        f"(risk={evaluation.total_risk_score}).",
        [i.rule_id for i in evaluation.evaluated],
    )


@extend_schema_view(
    list=extend_schema(tags=["eligibility"], summary="List eligibility checks for claim"),
    retrieve=extend_schema(tags=["eligibility"], summary="Get eligibility check"),
)
class EligibilityCheckViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    queryset = EligibilityCheck.objects.select_related(
        "claim", "coverage", "agent_run"
    ).prefetch_related("agent_run__rule_citations")
    serializer_class = EligibilityCheckSerializer
    parent_lookups = {"claim_id": "claim_id"}
    filterset_fields = ("result",)

    @extend_schema(
        tags=["eligibility"],
        summary="Run eligibility agent (rule evaluation)",
        request=None,
        responses={201: EligibilityCheckSerializer},
    )
    @action(detail=False, methods=["post"], url_path="run")
    def run_check(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        agent, _ = Agent.objects.get_or_create(
            agent_type=Agent.AgentType.ELIGIBILITY,
            defaults={"name": "Eligibility Agent", "version": "1.0.0"},
        )
        profile = get_profile(request)
        now = timezone.now()
        run = AgentRun.objects.create(
            claim=claim,
            agent=agent,
            mode=AgentRun.Mode.SHADOW,
            status=AgentRun.Status.RUNNING,
            started_at=now,
        )

        rules = list(
            rules_for_step(Rule.WorkflowStep.ELIGIBILITY, payer=claim.payer)
        )
        evaluation = evaluate_rules(claim, rules)
        result, confidence, missing, explanation, _cited = _map_eligibility_outcome(
            claim, evaluation
        )
        # Rule results SSOT: RuleCitation only (not AgentDecision M2M / cited_rule_ids JSON)
        persist_rule_citations(run, evaluation)

        decision_map = {
            EligibilityCheck.Result.ELIGIBLE: AgentDecision.Decision.ELIGIBLE,
            EligibilityCheck.Result.NOT_ELIGIBLE: AgentDecision.Decision.NOT_ELIGIBLE,
            EligibilityCheck.Result.NEEDS_REVIEW: AgentDecision.Decision.NEEDS_REVIEW,
        }
        AgentDecision.objects.create(
            agent_run=run,
            decision=decision_map[result],
            confidence_score=confidence,
            reasoning_text=explanation,
            missing_info=missing,
            risk_flags=[f"risk:{evaluation.total_risk_score}"]
            if evaluation.total_risk_score
            else [],
            recommended_action=(
                "Proceed to pre-auth"
                if result == EligibilityCheck.Result.ELIGIBLE
                else "Human review"
            ),
        )

        run.status = AgentRun.Status.COMPLETED
        run.completed_at = timezone.now()
        run.save(update_fields=["status", "completed_at"])

        check = EligibilityCheck.objects.create(
            claim=claim,
            coverage=claim.coverage,
            agent_run=run,
            result=result,
            confidence_score=confidence,
            missing_information=missing,
            explanation=explanation,
        )

        old = claim.status
        claim.status = Claim.Status.ELIGIBILITY_DONE
        claim.save(update_fields=["status", "updated_at"])
        ClaimStatusHistory.objects.create(
            claim=claim,
            from_status=old,
            to_status=claim.status,
            changed_by=profile,
            reason="Eligibility agent completed",
            source="agent",
        )
        if result == EligibilityCheck.Result.NEEDS_REVIEW:
            upsert_eligibility_inbox_item(claim)
        log_event(
            action="eligibility.run",
            entity_type="EligibilityCheck",
            entity_id=str(check.id),
            organization=claim.organization,
            actor=profile,
            actor_type="agent",
            claim_id=claim.claim_number,
            payload={
                "result": result,
                "confidence": confidence,
                "risk_score": evaluation.total_risk_score,
                "failed_rules": [i.rule_code for i in evaluation.failed],
            },
        )
        data = EligibilityCheckSerializer(check).data
        data["evaluation"] = evaluation.to_dict()
        return Response(data, status=status.HTTP_201_CREATED)
