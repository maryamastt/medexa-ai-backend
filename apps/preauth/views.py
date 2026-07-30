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
from apps.rules.models import Rule
from apps.rules.services import rules_for_step


class PreAuthRequestSerializer(serializers.ModelSerializer):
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


@extend_schema_view(
    list=extend_schema(tags=["preauth"], summary="List pre-auth requests for claim"),
    retrieve=extend_schema(tags=["preauth"], summary="Get pre-auth request"),
)
class PreAuthRequestViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    queryset = PreAuthRequest.objects.select_related("claim", "agent_run")
    serializer_class = PreAuthRequestSerializer
    parent_lookups = {"claim_id": "claim_id"}
    filterset_fields = ("result",)

    @extend_schema(
        tags=["preauth"],
        summary="Run pre-auth agent (stub)",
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
        rules = rules_for_step(Rule.WorkflowStep.PREAUTH, payer=claim.payer)

        fired = []
        required_docs = []
        for rule in rules:
            # Code-specific rules fire only when CPT matches; blank code = applies to all
            if rule.code and rule.code not in cpt_codes:
                continue
            fired.append(rule.pk)
            required_docs.extend(rule.condition_json.get("required_documents", []))

        if fired:
            result = PreAuthRequest.Result.REQUIRED
            confidence = 0.88
            likelihood = 0.55
            explanation = "Payer/CPT pre-auth rules matched claim lines."
            decision = AgentDecision.Decision.PREAUTH_REQUIRED
        elif not cpt_codes:
            result = PreAuthRequest.Result.NEEDS_REVIEW
            confidence = 0.5
            likelihood = None
            explanation = "No CPT codes on claim lines."
            decision = AgentDecision.Decision.NEEDS_REVIEW
        else:
            result = PreAuthRequest.Result.NOT_REQUIRED
            confidence = 0.8
            likelihood = 0.85
            explanation = "No active pre-auth rule matched."
            decision = AgentDecision.Decision.PREAUTH_NOT_REQUIRED

        agent_decision = AgentDecision.objects.create(
            agent_run=run,
            decision=decision,
            confidence_score=confidence,
            reasoning_text=explanation,
            recommended_action="Attach required docs" if fired else "Proceed",
            approval_likelihood=likelihood,
            risk_flags=["preauth_rule_hit"] if fired else [],
        )
        if fired:
            agent_decision.cited_rules.set(fired)

        run.status = AgentRun.Status.COMPLETED
        run.completed_at = timezone.now()
        run.save(update_fields=["status", "completed_at"])

        preauth = PreAuthRequest.objects.create(
            claim=claim,
            agent_run=run,
            result=result,
            confidence_score=confidence,
            approval_likelihood=likelihood,
            required_documents=list(set(required_docs)),
            risk_flags=["preauth_rule_hit"] if fired else [],
            cited_rule_ids=fired,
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
            payload={"result": result},
        )
        return Response(
            PreAuthRequestSerializer(preauth).data, status=status.HTTP_201_CREATED
        )
