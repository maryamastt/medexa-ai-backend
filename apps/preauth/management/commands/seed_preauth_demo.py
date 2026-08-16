"""
Seed a demo ServiceOrder for the Pre-Auth agent (WP-173).

Idempotent. Prints tenant UUID + order UUID for FE env / manual smoke tests.

Usage:
  python manage.py seed_preauth_demo
  python manage.py seed_preauth_demo --assess
"""

from __future__ import annotations

from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import Coverage, DictCpt, Patient, Payer
from apps.common.enums import AuthRequirement, OrderReleaseState, VisitType
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import ConsultationNote, Encounter, ServiceOrder, Visit


class Command(BaseCommand):
    help = "Seed a blocked outpatient ServiceOrder for Pre-Auth smoke testing."

    def add_arguments(self, parser):
        parser.add_argument(
            "--assess",
            action="store_true",
            help="Also run assess_order so the queue shows a Pending HITL row.",
        )
        parser.add_argument(
            "--cpt",
            default="99213",
            help="CPT code for the demo order (default 99213).",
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
        cpt_code = str(options["cpt"]).strip() or "99213"
        cpt, _ = DictCpt.objects.get_or_create(
            code=cpt_code, defaults={"description": "Office visit (preauth demo)"}
        )

        patient, created = Patient.objects.get_or_create(
            tenant=tenant, mrn="MRN-PREAUTH-DEMO"
        )
        if created or not patient.get_full_name():
            patient.set_full_name("Preauth Demo Patient")
            patient.set_emirates_id("784-1990-2222222-2")
            patient.save()

        coverage, created_cov = Coverage.objects.get_or_create(
            tenant=tenant, patient=patient, payer=payer
        )
        if created_cov:
            coverage.set_member_id("MEMBER-PREAUTH-1")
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

        order = (
            ServiceOrder.objects.filter(
                tenant=tenant,
                visit=visit,
                code=cpt,
                release_state=OrderReleaseState.BLOCKED,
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
                description=cpt.description or "Preauth demo order",
                ordered_by=reviewer,
                ordered_at=timezone.now(),
                auth_requirement=AuthRequirement.UNABLE_TO_DETERMINE,
                release_state=OrderReleaseState.BLOCKED,
            )
            created_order = True

        if options["assess"]:
            from apps.preauth.pipeline import assess_order

            result = assess_order(
                tenant_id=tenant.id,
                order_id=order.id,
                actor="seed_preauth_demo",
                correlation_id="seed-preauth-demo",
                near_sla_breach=False,
                include_narrative=True,
            )
            self.stdout.write(
                self.style.SUCCESS(
                    f"assessed authorizationRequestId={result.authorization_request_id} "
                    f"recommendation={result.recommendation.value} "
                    f"reviewStatus={result.review_status}"
                )
            )

        self.stdout.write(self.style.SUCCESS("Pre-Auth demo ready:"))
        self.stdout.write(f"  TENANT_ID={tenant.id}")
        self.stdout.write(f"  ORDER_ID={order.id}")
        self.stdout.write(f"  created_order={created_order}")
        self.stdout.write(
            "  FE: NEXT_PUBLIC_TENANT_ID=<TENANT_ID> then open "
            f"/orders/{order.id}/authorization"
        )
