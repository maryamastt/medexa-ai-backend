"""GET /api/preauth/demo-scenarios/ ΓÇö three BIG4 E2E demo orders for FE testing."""

from __future__ import annotations

from uuid import UUID

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import Tenant
from apps.encounters.models import ServiceOrder
from apps.preauth.management.commands.seed_preauth_demo import CASES


def _tenant_id(request: Request) -> UUID:
    raw = (
        request.headers.get("X-Tenant-Id")
        or request.query_params.get("tenantId")
        or getattr(getattr(request, "user", None), "tenant_id", None)
    )
    if not raw:
        demo = Tenant.objects.filter(slug="recon-demo").first()
        if demo is not None:
            return demo.id
        raise ValueError("tenantId required")
    return UUID(str(raw))


class PreauthDemoScenariosView(APIView):
    """
    Lists the three seeded demo ServiceOrders (A/B/C) when present.
    Run: python manage.py seed_preauth_demo [--assess]
    """

    def get(self, request: Request) -> Response:
        try:
            tenant_id = _tenant_id(request)
        except ValueError as exc:
            return Response(
                {"error": {"code": "VALIDATION", "message": str(exc)}},
                status=422,
            )

        items = []
        for spec in CASES:
            order = (
                ServiceOrder.objects.filter(
                    tenant_id=tenant_id,
                    code_id=spec["cpt"],
                    description__startswith=f"[DEMO {spec['key']}]",
                )
                .order_by("-ordered_at")
                .select_related("auth_request", "visit", "visit__patient")
                .first()
            )
            auth = order.auth_request if order else None
            recommendation = None
            narrative_preview = None
            if auth is not None:
                for item in auth.top_factors or []:
                    if isinstance(item, dict) and item.get("_recommendation"):
                        recommendation = str(item["_recommendation"])
                    if isinstance(item, dict) and item.get("_narrative"):
                        narrative_preview = str(item["_narrative"])[:280]
            items.append(
                {
                    "key": spec["key"],
                    "title": spec["title"],
                    "patientName": spec["patient_name"],
                    "serviceCode": spec["cpt"],
                    "serviceLabel": spec["cpt_label"],
                    "expect": spec["expect"],
                    "orderId": str(order.id) if order else None,
                    "seeded": order is not None,
                    "requirement": (auth.requirement if auth else None)
                    or (order.auth_requirement if order else None),
                    "recommendation": recommendation,
                    "reviewStatus": auth.review_status if auth else (
                        "NeedsAssess" if order else None
                    ),
                    "submissionStatus": auth.submission_status if auth else None,
                    "releaseState": order.release_state if order else None,
                    "narrativePreview": narrative_preview,
                    "href": (
                        f"/orders/{order.id}/authorization" if order else None
                    ),
                }
            )

        return Response(
            {
                "tenantId": str(tenant_id),
                "seedHint": "python manage.py seed_preauth_demo --assess",
                "items": items,
                "count": len(items),
            }
        )
