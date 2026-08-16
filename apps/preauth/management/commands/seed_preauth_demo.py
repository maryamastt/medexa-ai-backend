"""
Seed 3 controlled Pre-Auth demo encounters (WP-173 / BIG 4 §5.6).

Each case has a PriorAuthPolicy + ServiceOrder so assess outcomes are predictable:

  A — MRI 70551 / DAMAN Required + missing MRI report → MissingInfo, Pending, Blocked
  B — Office 99213 / DAMAN NotRequired → NotRequired, Released (no HITL submit)
  C — Arthroplasty 27447 / DAMAN no usable policy → UnableToDetermine → Escalate, Pending

Usage:
  python manage.py seed_preauth_demo
  python manage.py seed_preauth_demo --assess
"""

from __future__ import annotations

from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import Coverage, DictCpt, Patient, Payer
from apps.common.enums import (
    AuthRequirement,
    OrderReleaseState,
    PriorAuthRequirement,
    VisitType,
)
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import ConsultationNote, Encounter, ServiceOrder, Visit
from apps.preauth.models import PriorAuthPolicy

# Stable demo catalog — FE and docs reference these CPT codes.
CASES = (
    {
        "key": "A",
        "title": "Required + missing docs (HITL path)",
        "mrn": "MRN-PA-DEMO-A",
        "patient_name": "Amina Al Mansouri",
        "cpt": "70551",
        "cpt_label": "MRI brain without contrast",
        "policy": PriorAuthRequirement.REQUIRED,
        "required_docs": ["MRI report", "Clinical indication"],
        "policy_ref": "DEMO-DAMAN-70551-REQUIRED",
        "expect": "requirement=Required, recommendation=MissingInfo, review=Pending, release=Blocked",
    },
    {
        "key": "B",
        "title": "Not required (auto-release)",
        "mrn": "MRN-PA-DEMO-B",
        "patient_name": "Omar Hassan",
        "cpt": "99213",
        "cpt_label": "Office/outpatient visit established",
        "policy": PriorAuthRequirement.NOT_REQUIRED,
        "required_docs": [],
        "policy_ref": "DEMO-DAMAN-99213-NOTREQUIRED",
        "expect": "requirement=NotRequired, recommendation=NotRequired, review=NotRequired, release=Released",
    },
    {
        "key": "C",
        "title": "Unable to determine (escalate)",
        "mrn": "MRN-PA-DEMO-C",
        "patient_name": "Layla Rahman",
        "cpt": "27447",
        "cpt_label": "Total knee arthroplasty",
        "policy": PriorAuthRequirement.UNABLE_TO_DETERMINE,
        "required_docs": [],
        "policy_ref": "DEMO-DAMAN-27447-UTD",
        "expect": "requirement=UnableToDetermine, recommendation=Escalate, review=Pending, release=Blocked",
    },
)


class Command(BaseCommand):
    help = "Seed 3 Pre-Auth demo ServiceOrders + PriorAuthPolicy rows for E2E testing."

    def add_arguments(self, parser):
        parser.add_argument(
            "--assess",
            action="store_true",
            help="Run assess_order on each seeded order after create.",
        )

    def handle(self, *args, **options):
        tenant, _ = Tenant.objects.get_or_create(
            slug="recon-demo", defaults={"name": "Recon Demo Tenant"}
        )
        set_tenant_context(tenant.id)

        reviewer, _ = AppUser.objects.get_or_create(
            email="preauth.demo@medexa.local",
            defaults={
                "display_name": "Preauth Demo Reviewer",
                "tenant": tenant,
                "cognito_sub": "local:preauth-demo-reviewer",
            },
        )
        payer, _ = Payer.objects.get_or_create(
            payer_code="DAMAN", defaults={"name": "Daman"}
        )

        self.stdout.write(self.style.SUCCESS("Pre-Auth demo catalog ready:"))
        self.stdout.write(f"  TENANT_ID={tenant.id}")

        for spec in CASES:
            cpt, _ = DictCpt.objects.get_or_create(
                code=spec["cpt"], defaults={"description": spec["cpt_label"]}
            )
            PriorAuthPolicy.objects.update_or_create(
                payer="DAMAN",
                service_code=cpt,
                defaults={
                    "service_label": spec["cpt_label"],
                    "requirement": spec["policy"],
                    "condition": None,
                    "required_docs": list(spec["required_docs"]),
                    "policy_ref": spec["policy_ref"],
                    "deleted_at": None,
                },
            )

            patient, created = Patient.objects.get_or_create(
                tenant=tenant, mrn=spec["mrn"]
            )
            if created or not patient.get_full_name():
                patient.set_full_name(spec["patient_name"])
                patient.set_emirates_id(f"784-1990-100000{spec['key']}-1")
                patient.save()

            coverage, created_cov = Coverage.objects.get_or_create(
                tenant=tenant, patient=patient, payer=payer
            )
            if created_cov:
                coverage.set_member_id(f"MEM-PA-{spec['key']}")
                coverage.save()

            visit, _ = Visit.objects.get_or_create(
                tenant=tenant,
                patient=patient,
                facility_id=f"FAC-PA-{spec['key']}",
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
                facility_id=f"FAC-PA-{spec['key']}",
                clinician_id="DR-PREAUTH",
                defaults={"start_at": timezone.now()},
            )
            note, _ = ConsultationNote.objects.get_or_create(
                tenant=tenant, visit=visit, encounter=encounter
            )

            order = (
                ServiceOrder.objects.filter(
                    tenant=tenant,
                    visit=visit,
                    code=cpt,
                )
                .order_by("-ordered_at")
                .first()
            )
            created_order = False
            if order is None:
                order = ServiceOrder.objects.create(
                    tenant=tenant,
                    visit=visit,
                    encounter=encounter,
                    note=note,
                    code=cpt,
                    description=f"[DEMO {spec['key']}] {spec['cpt_label']}",
                    ordered_by=reviewer,
                    ordered_at=timezone.now(),
                    auth_requirement=AuthRequirement.UNABLE_TO_DETERMINE,
                    release_state=OrderReleaseState.BLOCKED,
                )
                created_order = True
            else:
                order.description = f"[DEMO {spec['key']}] {spec['cpt_label']}"
                order.save(update_fields=["description", "updated_at"])

            assess_line = "not assessed"
            if options["assess"]:
                from apps.preauth.pipeline import assess_order

                result = assess_order(
                    tenant_id=tenant.id,
                    order_id=order.id,
                    actor="seed_preauth_demo",
                    correlation_id=f"seed-preauth-{spec['key']}",
                    near_sla_breach=False,
                    include_narrative=True,
                )
                assess_line = (
                    f"rec={result.recommendation.value} "
                    f"review={result.review_status} "
                    f"release={result.release_state}"
                )

            self.stdout.write(
                f"  CASE {spec['key']}: {spec['title']}\n"
                f"    ORDER_ID={order.id} created={created_order}\n"
                f"    CPT={spec['cpt']} expect: {spec['expect']}\n"
                f"    assess: {assess_line}\n"
                f"    FE: /orders/{order.id}/authorization"
            )
