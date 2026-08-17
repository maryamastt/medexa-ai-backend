"""WP-61 — Freeze ServiceOrder into ClinicalSnapshot."""

from __future__ import annotations

from django.utils import timezone

from apps.encounters.models import ServiceOrder
from apps.preauth.types import ClinicalSnapshot
from uuid import UUID


class OrderNotFound(LookupError):
    pass


def freeze_order(*, tenant_id: UUID, order_id: UUID) -> ClinicalSnapshot:
    order = (
        ServiceOrder.objects.select_related(
            "visit",
            "visit__coverage",
            "visit__coverage__payer",
            "visit__patient",
            "encounter",
            "code",
            "note",
        )
        .filter(tenant_id=tenant_id, id=order_id)
        .first()
    )
    if order is None:
        raise OrderNotFound(f"ServiceOrder {order_id} not found for tenant")

    visit = order.visit
    coverage = visit.coverage if visit else None
    payer_code = None
    if coverage is not None and coverage.payer_id:
        payer_code = coverage.payer.payer_code

    diagnoses: list[str] = []
    note = order.note
    if note is not None:
        case = getattr(note, "finalized_cases", None)
        case_obj = case.select_related().first() if case is not None else None
        if case_obj is not None:
            diagnoses = list(
                case_obj.diagnoses.order_by("ordinal").values_list(
                    "code_id", flat=True
                )[:20]
            )

    facts: dict = {
        "documents": {},
        "quantity": order.units or 1,
        "is_time_based": bool(order.is_time_based),
    }

    return ClinicalSnapshot(
        tenant_id=tenant_id,
        order_id=order.id,
        patient_id=visit.patient_id,
        visit_id=visit.id if visit else None,
        encounter_id=order.encounter_id,
        facility_id=str(
            (visit.facility_id if visit else None)
            or (order.encounter.facility_id if order.encounter_id else "")
            or ""
        ),
        clinician_id=str(
            order.encounter.clinician_id if order.encounter_id else ""
        ),
        department=str(visit.department if visit else ""),
        service_code=str(order.code_id),
        service_label=str(order.description or order.code_id),
        payer_code=payer_code,
        coverage_id=coverage.id if coverage else None,
        emirate=None,
        diagnoses=tuple(str(d) for d in diagnoses),
        facts=facts,
        frozen_at=timezone.now(),
    )
