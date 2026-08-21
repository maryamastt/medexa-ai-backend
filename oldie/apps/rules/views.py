"""
apps/rules/views.py

Group K HTTP surface — API Spec §5.10.

The API exposes verbs, not fields. status/source/provenance/added_from are
read-only in RuleSerializer, so the only way to change a rule's lifecycle is
through the action endpoints below, each of which routes into a gated service
function. That is what makes todo #8's quarantine real rather than advisory: a
client cannot POST status="Active" onto a learned rule and skip the review it
was created to require.

POST /rule/evaluate/ is the endpoint everything else was built for. It is the
HTTP form of RuleContext — the tool-calling contract an LLM-driven agent hands
in. Read-only, so an agent can call it freely while reasoning, and the response
is the full explanation (citations, ruleset versions, the layer that blocked,
and any rule that could not be evaluated) rather than a bare verdict.
"""
from __future__ import annotations

from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.nesting import NestedViewMixin
from apps.rules.conflicts import find_conflicts_for
from apps.rules.evaluation import (
    BrvrLayer,
    BusinessRuleLayer,
    RegulatoryLayer,
    evaluate_rules,
)
from apps.rules.learned import activate_learned_rule
from apps.rules.models import Rule
from apps.rules.serializers import (
    RuleConflictSerializer,
    RuleContextRequestSerializer,
    RuleEvaluationResultSerializer,
    RuleSerializer,
)
from apps.rules.services import publish_or_replace_rule, retire_rule


def _actor(request) -> str:
    """
    Who is making this change, from the authenticated request — never from the
    body. created_by/updated_by are read-only in the serializer precisely so a
    client cannot claim to be someone else in the audit trail.
    """
    user = getattr(request, "user", None)
    return getattr(user, "email", "") or str(getattr(user, "pk", "") or "")


@extend_schema_view(
    list=extend_schema(tags=["rule"], summary="List rules"),
    retrieve=extend_schema(tags=["rule"], summary="Get rule"),
    create=extend_schema(tags=["rule"], summary="Create rule"),
    update=extend_schema(tags=["rule"], summary="Replace rule"),
    partial_update=extend_schema(tags=["rule"], summary="Update rule"),
    destroy=extend_schema(tags=["rule"], summary="Delete rule"),
)
class RuleViewSet(viewsets.ModelViewSet):
    queryset = Rule.objects.filter(deleted_at__isnull=True)
    serializer_class = RuleSerializer
    filterset_fields = ("workflow_step", "payer", "status", "source", "tenant", "code")
    search_fields = ("code", "scope", "condition")
    ordering_fields = ("code", "created_at", "updated_at")
    ordering = ("code",)

    @extend_schema(
        tags=["rule"],
        summary="Publish or replace a rule",
        request=RuleSerializer,
        responses={200: RuleSerializer, 201: RuleSerializer},
    )
    @action(detail=False, methods=["post"], url_path="publish")
    def publish(self, request):
        """
        Create or update a hand-authored rule, through the service gates.

        201 when the rule is new, 200 when an existing one was replaced —
        publish_or_replace_rule returns that flag rather than making the view
        guess. A malformed condition surfaces as 400 and a conflict as 409,
        both via the project exception handler, so there is no try/except here.
        """
        payload = self.get_serializer(data=request.data)
        payload.is_valid(raise_exception=True)
        data = payload.validated_data

        rule, created = publish_or_replace_rule(
            code=data["code"],
            workflow_step=data["workflow_step"],
            scope=data.get("scope", ""),
            condition=data.get("condition", ""),
            handling=data.get("handling", ""),
            tenant_id=data.get("tenant").pk if data.get("tenant") else None,
            payer=data.get("payer"),
            effective_from=data.get("effective_from"),
            effective_to=data.get("effective_to"),
            actor=_actor(request),
        )
        return Response(
            self.get_serializer(rule).data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )

    @extend_schema(tags=["rule"], summary="Retire a rule", request=None)
    @action(detail=True, methods=["post"], url_path="retire")
    def retire(self, request, pk=None):
        rule = retire_rule(self.get_object(), actor=_actor(request))
        return Response(self.get_serializer(rule).data)

    @extend_schema(
        tags=["rule"],
        summary="Activate a rule under review (WP-106 second checkpoint)",
        request=None,
        responses={200: RuleSerializer},
    )
    @action(detail=True, methods=["post"], url_path="activate")
    def activate(self, request, pk=None):
        """
        The human approval step for a WP-106 learned rule — no longer 410.

        activate_learned_rule() re-checks conflicts at the moment the rule
        gains power (the active ruleset may have moved on while it sat in the
        review queue) and refuses any status other than UNDER_REVIEW, so this
        cannot be used to resurrect a retired rule. A rule already Active
        returns 200 unchanged, which makes the endpoint safely retryable.
        """
        rule = activate_learned_rule(self.get_object(), actor=_actor(request))
        return Response(self.get_serializer(rule).data)

    @extend_schema(
        tags=["rule"],
        summary="Conflicts between this rule and the active ruleset",
        responses={200: RuleConflictSerializer(many=True)},
    )
    @action(detail=True, methods=["get"], url_path="conflicts")
    def conflicts(self, request, pk=None):
        """
        Read-only conflict report — the pre-flight a reviewer runs before
        approving a learned rule, without having to trigger a 409 to find out.
        """
        found = find_conflicts_for(self.get_object())
        return Response(RuleConflictSerializer(found, many=True).data)


@extend_schema(
    tags=["rule"],
    summary="Evaluate the rules engine against a context",
    request=RuleContextRequestSerializer,
    responses={200: RuleEvaluationResultSerializer},
)
class RuleEvaluateView(APIView):
    """
    POST /api/rule/evaluate/ — Group K's public entry point over HTTP.

    A POST that mutates nothing, deliberately: `facts` is an arbitrarily nested
    object (documents.imaging_report, diagnosis lists, dates) and that does not
    fit in query parameters. REST purism says GET for reads; a request body you
    can actually express wins, and it costs nothing here because there is no
    side effect for idempotency to protect.
    """

    def post(self, request):
        payload = RuleContextRequestSerializer(data=request.data)
        payload.is_valid(raise_exception=True)

        layers = None
        if payload.validated_data.get("include_admission"):
            layers = (
                BusinessRuleLayer(include_admission=True),
                RegulatoryLayer(),
                BrvrLayer(),
            )

        result = evaluate_rules(
            payload.to_rule_context(),
            layers=layers,
            as_of=payload.validated_data.get("as_of"),
        )
        return Response(RuleEvaluationResultSerializer(result).data)


class RuleCitationViewSet(viewsets.ViewSet):
    """
    Gone: the rule_citation TABLE was removed in the schema rewrite. Citations
    are now computed per evaluation and returned inline by /rule/evaluate/,
    not stored and fetched by id — see evaluation.RuleCitation.
    """

    def list(self, request, *args, **kwargs):
        return Response([])

    def retrieve(self, request, *args, **kwargs):
        return Response(
            {
                "detail": "RuleCitation is no longer stored; "
                "use POST /rule/evaluate/ for live citations."
            },
            status=status.HTTP_410_GONE,
        )


class ClaimRuleCitationViewSet(NestedViewMixin, viewsets.ViewSet):
    parent_lookups = {"claim_id": "case_id"}

    def list(self, request, *args, **kwargs):
        return Response([])

    def retrieve(self, request, *args, **kwargs):
        return Response(
            {
                "detail": "RuleCitation is no longer stored; "
                "use POST /rule/evaluate/ for live citations."
            },
            status=status.HTTP_410_GONE,
        )