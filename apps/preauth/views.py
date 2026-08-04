from django.utils import timezone
from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.agents.models import Agent, AgentDecision, AgentRun
from apps.audit.services import log_event
from apps.claims.exceptions import InvalidClaimTransition
from apps.claims.models import Claim
from apps.claims.services.status import claim_status_service
from apps.common.nesting import NestedViewMixin, get_profile, require_parent
from apps.preauth.models import PreAuthRequest, PriorAuthPolicy
from apps.claim_submission.services import handoff_to_submission
from apps.preauth.services import (
    apply_auth_status_update,
    apply_review_sla,
    derive_aggregate_action,
    lookup_prior_auth_requirement,
    submit_prior_auth,
    upsert_preauth_inbox_item,
)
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
            "policy_pre_auth_required",
            "aggregate_action",
            "confidence_score",
            "approval_likelihood",
            "score_factors",
            "required_documents",
            "risk_flags",
            "cited_rule_ids",
            "explanation",
            "auth_status",
            "auth_id",
            "auth_effective_from",
            "auth_effective_to",
            "authorized_units",
            "submission_channel",
            "checked_at",
        )
        read_only_fields = ("claim",)

    def get_cited_rule_ids(self, obj):
        return rule_ids_for_run(obj.agent_run)


class AuthStatusUpdateSerializer(serializers.Serializer):
    auth_status = serializers.ChoiceField(choices=PreAuthRequest.AuthStatus.choices)
    auth_id = serializers.CharField(required=False, allow_blank=True)
    auth_effective_from = serializers.DateField(required=False, allow_null=True)
    auth_effective_to = serializers.DateField(required=False, allow_null=True)
    authorized_units = serializers.DecimalField(
        max_digits=10, decimal_places=2, required=False, allow_null=True
    )


def _map_preauth_signals(evaluation, cpt_codes):
    """Confidence / docs / flags / explanation. Result+decision owned by aggregate."""
    if not cpt_codes:
        return 0.5, [], "No CPT codes on claim lines.", ["missing_cpt"]
    failed = evaluation.failed
    if evaluation.has_block_failure or failed:
        explanation = (
            f"Pre-auth rule evaluation failed (risk={evaluation.total_risk_score}). "
            + " ".join(f.message for f in failed[:3])
        )
        return (
            0.88,
            list(evaluation.missing_documents),
            explanation,
            ["preauth_rule_fail", f"risk:{evaluation.total_risk_score}"],
        )
    explanation = (
        f"No pre-auth rule failures (risk={evaluation.total_risk_score}); "
        f"evaluated {len(evaluation.evaluated)} rule(s)."
        if evaluation.evaluated
        else "No active pre-auth rules matched claim; pre-auth not required."
    )
    return 0.8, [], explanation, []


def _finish_run(*, claim, profile, run, evaluation=None, likelihood_info=None, **fields):
    aggregate_action = fields["aggregate_action"]
    needs_review = fields["needs_review"]
    next_status = (
        Claim.Status.PENDING_HUMAN_REVIEW
        if needs_review
        else Claim.Status.PREAUTH_DONE
    )
    reason = (
        "Pre-auth agent needs human review"
        if needs_review
        else "Pre-auth agent completed"
    )
    from_status = claim.status
    if (
        from_status != next_status
        and not claim_status_service.can_transition(from_status, next_status)
    ):
        return Response(
            {
                "detail": (
                    f"Cannot transition claim {claim.claim_number} "
                    f"from '{from_status}' to '{next_status}'. "
                    f"Allowed: {sorted(claim_status_service.allowed_targets(from_status)) or '∅'}."
                ),
                "from_status": from_status,
                "to_status": next_status,
            },
            status=status.HTTP_409_CONFLICT,
        )

    AgentDecision.objects.create(
        agent_run=run,
        decision=fields["decision"],
        confidence_score=fields["confidence"],
        reasoning_text=fields["explanation"],
        recommended_action=aggregate_action,
        approval_likelihood=fields.get("likelihood"),
        risk_flags=fields.get("flags") or [],
        missing_info=fields.get("required_docs") or [],
    )

    run.status = AgentRun.Status.COMPLETED
    run.completed_at = timezone.now()
    run.save(update_fields=["status", "completed_at"])

    preauth = PreAuthRequest.objects.create(
        claim=claim,
        agent_run=run,
        result=fields["result"],
        policy_pre_auth_required=fields["policy"],
        aggregate_action=aggregate_action,
        confidence_score=fields["confidence"],
        approval_likelihood=fields.get("likelihood"),
        score_factors=fields.get("score_factors") or [],
        required_documents=fields.get("required_docs") or [],
        risk_flags=fields.get("flags") or [],
        explanation=fields["explanation"],
    )

    try:
        if claim.status != next_status:
            claim_status_service.transition(
                claim,
                to_status=next_status,
                actor=profile,
                reason=reason,
                source="agent",
            )
            claim.refresh_from_db()
    except InvalidClaimTransition as exc:
        return Response(
            {
                "detail": str(exc),
                "from_status": from_status,
                "to_status": next_status,
            },
            status=status.HTTP_409_CONFLICT,
        )
    if needs_review:
        apply_review_sla(claim)
        upsert_preauth_inbox_item(claim, aggregate_action=aggregate_action)
    payload = {
        "result": fields["result"],
        "policy_pre_auth_required": fields["policy"],
        "aggregate_action": aggregate_action,
        "score_factors": fields.get("score_factors") or [],
    }
    if evaluation is not None:
        payload["risk_score"] = evaluation.total_risk_score
        payload["failed_rules"] = [i.rule_code for i in evaluation.failed]
    if likelihood_info is not None:
        payload["approval_likelihood"] = likelihood_info.to_dict()
    log_event(
        action="preauth.run",
        entity_type="PreAuthRequest",
        entity_id=str(preauth.id),
        organization=claim.organization,
        actor=profile,
        actor_type="agent",
        claim_id=claim.claim_number,
        payload=payload,
    )

    submission = None
    if (
        fields["policy"] == PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED
        and not needs_review
    ):
        try:
            submission = handoff_to_submission(
                claim,
                actor=profile,
                reason="PriorAuthPolicy not_required; skip to claim submission",
            )
            claim.refresh_from_db()
        except InvalidClaimTransition as exc:
            return Response(
                {"detail": str(exc), "claim_status": claim.status},
                status=status.HTTP_409_CONFLICT,
            )

    data = PreAuthRequestSerializer(preauth).data
    if evaluation is not None:
        data["evaluation"] = evaluation.to_dict()
    if likelihood_info is not None:
        data["approval_likelihood_detail"] = likelihood_info.to_dict()
    if submission is not None:
        data["submission_id"] = submission.id
        data["submission_status"] = submission.status
        data["claim_status"] = claim.status
    return Response(data, status=status.HTTP_201_CREATED)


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

        cpt_codes = sorted({ln.cpt_code for ln in claim.lines.all() if ln.cpt_code})
        policy = lookup_prior_auth_requirement(claim)
        base = dict(claim=claim, profile=profile, run=run, policy=policy)

        if policy == PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED:
            return _finish_run(
                **base,
                result=PreAuthRequest.Result.NOT_REQUIRED,
                decision=AgentDecision.Decision.PREAUTH_NOT_REQUIRED,
                confidence=0.9,
                explanation="PriorAuthPolicy: pre-auth not required for claim CPT(s).",
                aggregate_action=PreAuthRequest.AggregateAction.APPROVE,
                needs_review=False,
            )

        if policy == PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE:
            return _finish_run(
                **base,
                result=PreAuthRequest.Result.NEEDS_REVIEW,
                decision=AgentDecision.Decision.NEEDS_REVIEW,
                confidence=0.5,
                explanation="PriorAuthPolicy: enable_to_determine — human review required.",
                flags=["policy_enable_to_determine"],
                aggregate_action=PreAuthRequest.AggregateAction.FLAG,
                needs_review=True,
            )

        rules = list(rules_for_step(Rule.WorkflowStep.PREAUTH, payer=claim.payer))
        evaluation = evaluate_rules(claim, rules)
        confidence, required_docs, explanation, flags = _map_preauth_signals(
            evaluation, cpt_codes
        )
        aggregate = derive_aggregate_action(evaluation, policy=policy)
        needs_review = aggregate != PreAuthRequest.AggregateAction.APPROVE
        if needs_review:
            result, decision = (
                PreAuthRequest.Result.NEEDS_REVIEW,
                AgentDecision.Decision.NEEDS_REVIEW,
            )
        else:
            result, decision = (
                PreAuthRequest.Result.NOT_REQUIRED,
                AgentDecision.Decision.PREAUTH_NOT_REQUIRED,
            )

        likelihood_info = compute_approval_likelihood(
            claim, evaluation, cpt_codes=cpt_codes
        )
        persist_rule_citations(run, evaluation)

        return _finish_run(
            **base,
            result=result,
            decision=decision,
            confidence=confidence,
            explanation=explanation,
            flags=flags,
            required_docs=required_docs,
            aggregate_action=aggregate,
            likelihood=likelihood_info.score,
            score_factors=list(likelihood_info.top_factors),
            needs_review=needs_review,
            evaluation=evaluation,
            likelihood_info=likelihood_info,
        )

    @extend_schema(
        tags=["preauth"],
        summary="Submit prior auth via stub channel",
        request=None,
        responses={200: PreAuthRequestSerializer},
    )
    @action(detail=False, methods=["post"], url_path="submit")
    def submit(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        try:
            preauth = submit_prior_auth(claim)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except InvalidClaimTransition as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        return Response(PreAuthRequestSerializer(preauth).data)

    @extend_schema(
        tags=["preauth"],
        summary="Update prior-auth tracking status",
        request=AuthStatusUpdateSerializer,
        responses={200: PreAuthRequestSerializer},
    )
    @action(detail=True, methods=["patch"], url_path="auth-status")
    def auth_status(self, request, claim_id=None, pk=None):
        claim = require_parent(Claim, claim_id)
        preauth = self.get_object()
        if preauth.claim_id != claim.id:
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        ser = AuthStatusUpdateSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        data = ser.validated_data
        try:
            preauth = apply_auth_status_update(
                preauth,
                auth_status=data["auth_status"],
                auth_id=data.get("auth_id"),
                auth_effective_from=data.get("auth_effective_from"),
                auth_effective_to=data.get("auth_effective_to"),
                authorized_units=data.get("authorized_units"),
                profile=get_profile(request),
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except InvalidClaimTransition as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        return Response(PreAuthRequestSerializer(preauth).data)

