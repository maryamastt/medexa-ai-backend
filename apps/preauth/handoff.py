"""
Encounter → ServiceOrder handoff for WP-173.

Creates (or reuses) a ServiceOrder so the FE can open
`/orders/{orderId}/authorization` after Send-to-Claims.
"""

from __future__ import annotations

from uuid import UUID

from django.db import transaction
from django.utils import timezone
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import Coverage, DictCpt, Patient, Payer
from apps.common.enums import (
    AuthRequirement,
    OrderReleaseState,
    VisitType,
)
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import ConsultationNote, Encounter, ServiceOrder, Visit


def _tenant_id(request: Request, body: dict) -> UUID:
    raw = (
        request.headers.get("X-Tenant-Id")
        or body.get("tenantId")
        or request.query_params.get("tenantId")
        or getattr(getattr(request, "user", None), "tenant_id", None)
    )
    if not raw:
        # Prefer the seeded recon-demo tenant when callers omit the header.
        demo = Tenant.objects.filter(slug="recon-demo").first()
        if demo is not None:
            return demo.id
        raise ValueError("tenantId required")
    return UUID(str(raw))


def _extract_cpt(code: str | None) -> str:
    raw = (code or "99213").strip()
    # Accept "99213 — Office visit" from FE review coding.
    token = raw.split()[0].split("—")[0].split("-")[0].strip()
    return token or "99213"


class PreauthHandoffView(APIView):
    """
    POST /api/preauth/handoff/

    Body (all optional except that a CPT is defaulted):
      tenantId, patientName, mrn, payerCode, serviceCode, serviceLabel, diagnosis
    """

    @transaction.atomic
    def post(self, request: Request) -> Response:
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
        except ValueError as exc:
            return Response(
                {"error": {"code": "VALIDATION", "message": str(exc)}},
                status=422,
            )

        set_tenant_context(tenant_id)
        tenant = Tenant.objects.get(pk=tenant_id)

        reviewer, _ = AppUser.objects.get_or_create(
            email="preauth.handoff@medexa.local",
            defaults={
                "display_name": "Preauth Handoff",
                "tenant": tenant,
                "cognito_sub": "local:preauth-handoff",
            },
        )

        payer_code = str(body.get("payerCode") or "DAMAN").strip().upper() or "DAMAN"
        payer, _ = Payer.objects.get_or_create(
            payer_code=payer_code, defaults={"name": payer_code.title()}
        )

        cpt_code = _extract_cpt(body.get("serviceCode"))
        cpt, _ = DictCpt.objects.get_or_create(
            code=cpt_code,
            defaults={
                "description": str(body.get("serviceLabel") or cpt_code)[:255],
            },
        )

        mrn = str(body.get("mrn") or f"MRN-PA-{cpt_code}").strip()
        patient, created_patient = Patient.objects.get_or_create(
            tenant=tenant, mrn=mrn
        )
        if created_patient or not patient.get_full_name():
            patient.set_full_name(str(body.get("patientName") or "Preauth Demo Patient"))
            if not patient.get_emirates_id():
                patient.set_emirates_id("784-1990-0000001-1")
            patient.save()

        coverage, created_cov = Coverage.objects.get_or_create(
            tenant=tenant, patient=patient, payer=payer
        )
        if created_cov:
            coverage.set_member_id(f"MEM-{payer_code}-1")
            coverage.save()

        visit, _ = Visit.objects.get_or_create(
            tenant=tenant,
            patient=patient,
            facility_id="FAC-PREAUTH",
            defaults={
                "department": "OPD",
                "visit_type": VisitType.WALK_IN,
                "checked_in_at": timezone.now(),
                "checked_in_by": reviewer,
                "coverage": coverage,
            },
        )
        if visit.coverage_id is None:
            visit.coverage = coverage
            visit.save(update_fields=["coverage"])

        encounter, _ = Encounter.objects.get_or_create(
            tenant=tenant,
            patient=patient,
            facility_id="FAC-PREAUTH",
            clinician_id="DR-PREAUTH",
            defaults={"start_at": timezone.now()},
        )
        note, _ = ConsultationNote.objects.get_or_create(
            tenant=tenant, visit=visit, encounter=encounter
        )

        # Reuse an open blocked order for the same visit+CPT when present.
        existing = (
            ServiceOrder.objects.filter(
                tenant_id=tenant_id,
                visit=visit,
                code=cpt,
                release_state=OrderReleaseState.BLOCKED,
            )
            .order_by("-ordered_at")
            .first()
        )
        if existing is not None:
            return Response(
                {
                    "orderId": str(existing.id),
                    "tenantId": str(tenant_id),
                    "created": False,
                    "authRequirement": existing.auth_requirement,
                    "releaseState": existing.release_state,
                }
            )

        label = str(
            body.get("serviceLabel")
            or cpt.description
            or body.get("diagnosis")
            or cpt_code
        )
        order = ServiceOrder.objects.create(
            tenant=tenant,
            visit=visit,
            encounter=encounter,
            note=note,
            code=cpt,
            description=label[:500],
            ordered_by=reviewer,
            ordered_at=timezone.now(),
            auth_requirement=AuthRequirement.UNABLE_TO_DETERMINE,
            release_state=OrderReleaseState.BLOCKED,
        )
        return Response(
            {
                "orderId": str(order.id),
                "tenantId": str(tenant_id),
                "created": True,
                "authRequirement": order.auth_requirement,
                "releaseState": order.release_state,
            },
            status=201,
        )
