from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.agents.models import Agent
from apps.audit.services import log_event
from apps.claims.models import Claim
from apps.common.nesting import get_profile, require_parent
from apps.rules.services import run_agent_stub_with_rules


class ReconciliationRunView(APIView):
    @extend_schema(
        tags=["reconciliation"],
        summary="Run reconciliation agent (rules stub)",
        request=None,
        responses={201: dict},
    )
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        profile = get_profile(request)
        result = run_agent_stub_with_rules(
            claim=claim,
            agent_type=Agent.AgentType.RECONCILIATION,
            agent_name="Reconciliation Agent",
        )
        log_event(
            action="reconciliation.run",
            entity_type="Claim",
            entity_id=str(claim.id),
            organization=claim.organization,
            actor=profile,
            actor_type="agent",
            claim_id=claim.claim_number,
            payload={"rule_count": result["rule_count"]},
        )
        return Response(result, status=status.HTTP_201_CREATED)
