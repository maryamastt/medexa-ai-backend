from django.db.models import Q
from django.utils import timezone
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.agents.models import Agent, AgentDecision, AgentRun
from apps.audit.models import AuditEvent
from apps.claims.models import Claim, ClaimStatusHistory
from apps.preauth.models import PreAuthRequest
from apps.rules.models import Rule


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


class PreAuthRequestViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = PreAuthRequest.objects.select_related("claim", "agent_run")
    serializer_class = PreAuthRequestSerializer
    filterset_fields = ("claim", "result")

    @action(detail=False, methods=["post"], url_path="run")
    def run_check(self, request):
        claim_id = request.data.get("claim")
        try:
            claim = Claim.objects.prefetch_related("lines").get(pk=claim_id)
        except Claim.DoesNotExist:
            return Response({"detail": "Claim not found."}, status=404)

        agent, _ = Agent.objects.get_or_create(
            agent_type=Agent.AgentType.PREAUTH,
            defaults={"name": "Pre-Authorization Agent", "version": "1.0.0"},
        )
        profile = (
            request.user if getattr(request.user, "is_authenticated", False) else None
        )
        run = AgentRun.objects.create(
            claim=claim,
            agent=agent,
            mode=AgentRun.Mode.SHADOW,
            status=AgentRun.Status.RUNNING,
            started_at=timezone.now(),
        )

        cpt_codes = [ln.cpt_code for ln in claim.lines.all() if ln.cpt_code]
        rules = Rule.objects.filter(
            status=Rule.Status.ACTIVE,
            rule_type=Rule.RuleType.PREAUTH,
        ).filter(Q(payer__isnull=True) | Q(payer=claim.payer))

        fired = []
        required_docs = []
        for rule in rules:
            if rule.code and rule.code in cpt_codes:
                fired.append(rule.id)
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
        from apps.claims.services.status import claim_status_service

        # Map preauth outcome onto FSM from ready_for_preauth
        if claim.status == Claim.Status.READY_FOR_PREAUTH:
            if result == PreAuthRequest.Result.NEEDS_REVIEW:
                next_status = Claim.Status.PENDING_HUMAN_REVIEW
            elif result == PreAuthRequest.Result.REQUIRED:
                next_status = Claim.Status.PENDING_HUMAN_REVIEW
            else:
                next_status = Claim.Status.APPROVED
            claim_status_service.transition(
                claim,
                to_status=next_status,
                actor=profile,
                reason="Pre-auth agent completed",
                source="agent",
            )
        AuditEvent.objects.create(
            organization=claim.organization,
            actor=profile,
            actor_type="agent",
            action="preauth.run",
            entity_type="PreAuthRequest",
            entity_id=str(preauth.id),
            claim_id=claim.claim_number,
            payload={"result": result, "from_status": old},
        )
        return Response(
            PreAuthRequestSerializer(preauth).data, status=status.HTTP_201_CREATED
        )
