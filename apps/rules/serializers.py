"""
apps/rules/serializers.py

API Spec §5.10 (rules) and §4.8 (citation payload) — the HTTP contract for
Group K.

Two kinds of serializer here, and the split is forced by what they serialize.

Rule is a Django model, so RuleSerializer is a ModelSerializer — with an
explicit field list and an aggressive read_only_fields, because ModelSerializer
otherwise couples the public API to the table: add a column, and it silently
appears in the API.

RuleEvaluationResult, LayerResult, RuleCitation, RuleSkip and RuleConflict are
frozen dataclasses, not models. ModelSerializer cannot touch them. Plain
Serializer works because DRF reads fields with getattr(), which does not care
whether the object is an ORM row or a dataclass — the same structural-typing
instinct as _Scoreable in selectors.py.
"""
from __future__ import annotations

from rest_framework import serializers

from apps.common.enums import RuleLayerOutcome, WorkflowStep
from apps.rules.models import Rule
from apps.rules.selectors import RuleContext


class RuleSerializer(serializers.ModelSerializer):
    """
    The Rule read/write contract.

    read_only_fields is the security boundary of this whole app, not a
    convenience. status, source, provenance and added_from are all machine-owned:

      status      — todo #8 quarantines learned rules as UNDER_REVIEW so a
                    machine-authored rule cannot fire until a human approves it.
                    If a client can POST status="Active", that entire mechanism
                    is bypassed with one JSON field. It changes only through
                    POST /rule/{id}/activate/ and /retire/, which run the gates.
      source      — Medexa vs Learned is a statement about who authored the rule.
                    A client asserting "Learned" would forge provenance.
      provenance
      added_from  — the WP-106 lineage trail. Written by learned.py, never by a
                    caller.

    The API exposes verbs for these, not fields. Safety enforced in a service
    function is not enforced at all if the API lets clients write the columns
    that function controls.

    condition is declared explicitly rather than derived. ModelSerializer reads
    allow_blank straight off the model field, so the API contract would silently
    inherit whatever that column happens to say — and an empty condition is a
    legitimate always-applies rule here (evaluate_condition("") is True), not
    missing data. Stating it on the serializer keeps the wire contract defined
    where the wire contract lives, instead of depending on a model flag two
    files away.
    """

    condition = serializers.CharField(
        required=False, allow_blank=True, default="", trim_whitespace=False
    )

    class Meta:
        model = Rule
        fields = (
            "id",
            "tenant",
            "code",
            "source",
            "payer",
            "workflow_step",
            "scope",
            "condition",
            "handling",
            "provenance",
            "status",
            "added_from",
            "effective_from",
            "effective_to",
            "created_by",
            "updated_by",
            "created_at",
            "updated_at",
        )
        read_only_fields = (
            "id",
            "source",
            "provenance",
            "status",
            "added_from",
            "created_by",
            "updated_by",
            "created_at",
            "updated_at",
        )


class RuleCitationSerializer(serializers.Serializer):
    """One line of the "why" — API Spec §4.8/§5.10."""

    source = serializers.CharField(read_only=True)
    code = serializers.CharField(read_only=True)
    outcome = serializers.CharField(read_only=True)
    text = serializers.CharField(read_only=True)
    rule_id = serializers.UUIDField(read_only=True, allow_null=True)
    ruleset_version = serializers.CharField(read_only=True, allow_blank=True)


class RuleSkipSerializer(serializers.Serializer):
    """
    A rule that could not be evaluated. Present in the response on purpose:
    the API has to be able to say "decided, but one rule was unevaluable"
    rather than implying the picture was complete.
    """

    code = serializers.CharField(read_only=True)
    reason = serializers.CharField(read_only=True)


class LayerResultSerializer(serializers.Serializer):
    """One pipeline layer's verdict, so a reviewer can see WHICH layer blocked."""

    layer = serializers.CharField(read_only=True)
    outcome = serializers.CharField(read_only=True)
    citations = RuleCitationSerializer(many=True, read_only=True)
    skipped = RuleSkipSerializer(many=True, read_only=True)
    escalate = serializers.BooleanField(read_only=True)


class RuleEvaluationResultSerializer(serializers.Serializer):
    """
    The full Group K answer — what POST /rule/evaluate/ returns.

    citations, skipped, needs_escalation and blocked are all @property on the
    dataclass, and DRF reads them with getattr() exactly like plain fields.
    Derived values stay derived: the flat citation list is never stored, so it
    can never disagree with the per-layer lists it is computed from.
    """

    outcome = serializers.CharField(read_only=True)
    as_of = serializers.DateField(read_only=True)
    blocked = serializers.BooleanField(read_only=True)
    needs_escalation = serializers.BooleanField(read_only=True)
    layers = LayerResultSerializer(many=True, read_only=True)
    citations = RuleCitationSerializer(many=True, read_only=True)
    skipped = RuleSkipSerializer(many=True, read_only=True)


class RuleIntervalSerializer(serializers.Serializer):
    """One side of a conflict, as reported by conflicts.py."""

    code = serializers.CharField(read_only=True)
    workflow_step = serializers.CharField(read_only=True)
    payer = serializers.CharField(read_only=True, allow_null=True)
    handling = serializers.CharField(read_only=True)
    rule_id = serializers.UUIDField(read_only=True, allow_null=True)


class RuleConflictSerializer(serializers.Serializer):
    """
    A detected conflict, including the overlap window — which is the actionable
    part. Very often the fix is to close one rule's effective_to rather than
    rewrite either rule's logic, and the author can only see that if the
    response tells them which dates are ambiguous.
    """

    left = RuleIntervalSerializer(read_only=True)
    right = RuleIntervalSerializer(read_only=True)
    overlap_start = serializers.DateField(read_only=True)
    overlap_end = serializers.DateField(read_only=True)


class RuleContextRequestSerializer(serializers.Serializer):
    """
    The request body for POST /rule/evaluate/ — the agent's tool-calling input.

    This is the HTTP form of RuleContext from todo #4, and it is why an
    LLM-driven agent can be a caller at all: the agent describes a situation in
    validated JSON and never touches a queryset, a rule row, or a status field.

    facts uses default=dict, not default={}. A bare {} would be evaluated once
    at class-definition time and shared by every request — the same mutable
    default trap as models.py and RuleContext. A callable builds a fresh one
    per request.
    """

    workflow_step = serializers.ChoiceField(choices=WorkflowStep.choices)
    tenant_id = serializers.UUIDField(required=False, allow_null=True)
    payer = serializers.CharField(
        required=False, allow_null=True, allow_blank=True
    )
    facts = serializers.DictField(required=False, default=dict)
    as_of = serializers.DateField(required=False, allow_null=True)
    include_admission = serializers.BooleanField(required=False, default=False)

    def to_rule_context(self) -> RuleContext:
        """
        Validated JSON to the frozen dataclass the engine actually consumes.

        Deliberately a method on the serializer rather than logic in the view:
        the translation from wire format to domain object belongs with the wire
        format's definition, so the view stays three lines and there is exactly
        one place this conversion can be wrong.
        """
        data = self.validated_data
        return RuleContext(
            workflow_step=data["workflow_step"],
            tenant_id=data.get("tenant_id"),
            payer=data.get("payer") or None,
            facts=data.get("facts") or {},
        )