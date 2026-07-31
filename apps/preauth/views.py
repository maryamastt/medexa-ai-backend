from django.utils import timezone
from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.agents.models import Agent, AgentDecision, AgentRun
from apps.audit.services import log_event
from apps.claims.models import Claim, ClaimStatusHistory
from apps.common.nesting import NestedViewMixin, get_profile, require_parent
from apps.preauth.models import PreAuthRequest
from apps.rules.citations import persist_rule_citations, rule_ids_for_run
from apps.rules.evaluation import evaluate_rules
from apps.rules.models import Rule
from apps.rules.scoring import compute_approval_likelihood
from apps.rules.services import rules_for_step


class PreAuthRequestSerializer(serializers.ModelSerializer):
    cited_rule_ids = serializers.SerializerMethodField()

    class Meta:
        model = PreAuthRequest
        fields = (
            "id",
            "claim",
            "agent_run",
            "result",
            "confidence_score",
            "approval_likelihood",
            "required_documents",
            "risk_flags",
            "cited_rule_ids",
            "explanation",
            "checked_at",
        )
        read_only_fields = ("claim",)

    def get_cited_rule_ids(self, obj):
        return rule_ids_for_run(obj.agent_run)


def _map_preauth_outcome(claim, evaluation, cpt_codes):
    failed = evaluation.failed
    cited = [i.rule_id for i in failed] or [i.rule_id for i in evaluation.evaluated]
    missing_docs = list(evaluation.missing_documents)

    if not cpt_codes and not evaluation.evaluated:
        return (
            PreAuthRequest.Result.NEEDS_REVIEW,
            0.5,
            [],
            [],
            "No CPT codes on claim lines.",
            AgentDecision.Decision.NEEDS_REVIEW,
            [],
        )

    if evaluation.has_block_failure or failed:
        result = PreAuthRequest.Result.REQUIRED
        if evaluation.has_block_failure and not any(
            i.evidence.get("missing_documents") or i.evidence.get("requires_cpt")
            for i in failed
        ):
            if any("coverage" in i.message.lower() for i in failed):
                result = PreAuthRequest.Result.NEEDS_REVIEW
        confidence = 0.88 if result == PreAuthRequest.Result.REQUIRED else 0.55
        explanation = (
            f"Pre-auth rule evaluation failed (risk={evaluation.total_risk_score}). "
            + " ".join(f.message for f in failed[:3])
        )
        decision = (
            AgentDecision.Decision.PREAUTH_REQUIRED
            if result == PreAuthRequest.Result.REQUIRED
            else AgentDecision.Decision.NEEDS_REVIEW
        )
        flags = ["preauth_rule_fail", f"risk:{evaluation.total_risk_score}"]
        return (
            result,
            confidence,
            missing_docs,
            cited,
            explanation,
            decision,
            flags,
        )

    if not cpt_codes:
        return (
            PreAuthRequest.Result.NEEDS_REVIEW,
            0.5,
            [],
            cited,
            "No CPT codes on claim lines.",
            AgentDecision.Decision.NEEDS_REVIEW,
            [],
        )

    explanation = (
        f"No pre-auth rule failures (risk={evaluation.total_risk_score}); "
        f"evaluated {len(evaluation.evaluated)} rule(s)."
        if evaluation.evaluated
        else "No active pre-auth rules matched claim; pre-auth not required."
    )
    return (
        PreAuthRequest.Result.NOT_REQUIRED,
        0.8,
        [],
        cited if evaluation.evaluated else [],
        explanation,
        AgentDecision.Decision.PREAUTH_NOT_REQUIRED,
        [],
    )


@extend_schema_view(
    list=extend_schema(tags=["preauth"], summary="List pre-auth requests for claim"),
    retrieve=extend_schema(tags=["preauth"], summary="Get pre-auth request"),
)
class PreAuthRequestViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    queryset = PreAuthRequest.objects.select_related("claim", "agent_run").prefetch_related(
        "agent_run__rule_citations"
    )
    serializer_class = PreAuthRequestSerializer
    parent_lookups = {"claim_id": "claim_id"}
    filterset_fields = ("result",)

    @extend_schema(
        tags=["preauth"],
        summary="Run pre-auth agent (rule evaluation)",
        request=None,
        responses={201: PreAuthRequestSerializer},
    )
    @action(detail=False, methods=["post"], url_path="run")
    def run_check(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        agent, _ = Agent.objects.get_or_create(
            agent_type=Agent.AgentType.PREAUTH,
            defaults={"name": "Pre-Authorization Agent", "version": "1.0.0"},
        )
        profile = get_profile(request)
        run = AgentRun.objects.create(
            claim=claim,
            agent=agent,
            mode=AgentRun.Mode.SHADOW,
            status=AgentRun.Status.RUNNING,
            started_at=timezone.now(),
        )

        cpt_codes = [ln.cpt_code for ln in claim.lines.all() if ln.cpt_code]
        rules = list(rules_for_step(Rule.WorkflowStep.PREAUTH, payer=claim.payer))
        evaluation = evaluate_rules(claim, rules)
        (
            result,
            confidence,
            required_docs,
            _cited,
            explanation,
            decision,
            flags,
        ) = _map_preauth_outcome(claim, evaluation, cpt_codes)
        likelihood_info = compute_approval_likelihood(
            claim, evaluation, cpt_codes=cpt_codes
        )
        likelihood = likelihood_info.score

        # Rule results SSOT: RuleCitation only
        persist_rule_citations(run, evaluation)

        AgentDecision.objects.create(
            agent_run=run,
            decision=decision,
            confidence_score=confidence,
            reasoning_text=explanation,
            recommended_action="Attach required docs" if required_docs else "Proceed",
            approval_likelihood=likelihood,
            risk_flags=flags,
            missing_info=required_docs,
        )

        run.status = AgentRun.Status.COMPLETED
        run.completed_at = timezone.now()
        run.save(update_fields=["status", "completed_at"])

        preauth = PreAuthRequest.objects.create(
            claim=claim,
            agent_run=run,
            result=result,
            confidence_score=confidence,
            approval_likelihood=likelihood,
            required_documents=required_docs,
            risk_flags=flags,
            explanation=explanation,
        )

        old = claim.status
        claim.status = Claim.Status.PREAUTH_DONE
        claim.save(update_fields=["status", "updated_at"])
        ClaimStatusHistory.objects.create(
            claim=claim,
            from_status=old,
            to_status=claim.status,
            changed_by=profile,
            reason="Pre-auth agent completed",
            source="agent",
        )
        log_event(
            action="preauth.run",
            entity_type="PreAuthRequest",
            entity_id=str(preauth.id),
            organization=claim.organization,
            actor=profile,
            actor_type="agent",
            claim_id=claim.claim_number,
            payload={
                "result": result,
                "risk_score": evaluation.total_risk_score,
                "failed_rules": [i.rule_code for i in evaluation.failed],
                "approval_likelihood": likelihood_info.to_dict(),
            },
        )
        data = PreAuthRequestSerializer(preauth).data
        data["evaluation"] = evaluation.to_dict()
        data["approval_likelihood_detail"] = likelihood_info.to_dict()
        return Response(data, status=status.HTTP_201_CREATED)
