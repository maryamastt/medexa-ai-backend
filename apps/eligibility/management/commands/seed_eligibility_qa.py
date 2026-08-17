"""Seed deterministic local/QA Eligibility records. Never contacts Supabase."""

from datetime import date, timedelta
from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import Coverage, Patient, Payer
from apps.common.enums import CoverageStatus, Gender, VisitType
from apps.common.encryption import hash_value
from apps.encounters.models import Visit


class Command(BaseCommand):
    help = "Seed five deterministic visit-centric Eligibility scenarios in local PostgreSQL."

    def add_arguments(self, parser):
        parser.add_argument("--tenant-slug", default="eligibility-qa")

    def handle(self, *args, **options):
        tenant, _ = Tenant.objects.get_or_create(slug=options["tenant_slug"], defaults={"name": "Eligibility QA"})
        user, _ = AppUser.objects.get_or_create(
            cognito_sub="eligibility-qa-reviewer", defaults={"tenant": tenant, "email": "eligibility.qa@medexa.local", "display_name": "Eligibility QA Reviewer"}
        )
        payer, _ = Payer.objects.get_or_create(payer_code="MOCK-QA", defaults={"name": "Mock QA Payer"})
        scenarios = ("ELIGIBLE", "NOT-ELIGIBLE", "AMBIGUOUS", "PENDING", "EMERGENCY-BYPASS")
        for index, scenario in enumerate(scenarios, start=1):
            eid = f"784-199{index}-{index:07d}-{index}"
            patient = Patient.objects.filter(tenant=tenant, mrn=f"QA-{index}").first()
            if patient is None:
                patient = Patient(tenant=tenant, mrn=f"QA-{index}", date_of_birth=date(1990 + index, 1, 1), gender=Gender.MALE)
                patient.set_emirates_id(eid)
                patient.set_full_name(f"Synthetic Eligibility Patient {index}")
                patient.save()
            coverage, created = Coverage.objects.get_or_create(
                tenant=tenant, patient=patient, payer=payer,
                member_id_hash=hash_value(f"QA-MEMBER-{index}"),
                defaults={"member_id_enc": b"qa", "status": CoverageStatus.ACTIVE, "plan_name": f"MEDEXA-QA-SCENARIO-{scenario}", "effective_from": date.today() - timedelta(days=30), "effective_to": date.today() + timedelta(days=30)},
            )
            if created:
                coverage.set_member_id(f"QA-MEMBER-{index}")
                coverage.save(update_fields=["member_id_enc", "member_id_hash", "updated_at"])
            Visit.objects.get_or_create(
                tenant=tenant, patient=patient, department_key=f"qa-{index}", registered_on=date.today(),
                defaults={"coverage": coverage, "facility_id": "QA-FACILITY", "department": f"QA {index}", "visit_type": VisitType.EMERGENCY if scenario == "EMERGENCY-BYPASS" else VisitType.SCHEDULED, "checked_in_at": timezone.now(), "checked_in_by": user, "requested_cpt_code": "99213", "service_description": "Synthetic QA visit", "benefit_category": "Evaluation and Management"},
            )
        self.stdout.write(self.style.SUCCESS(f"Eligibility QA seed ready for tenant {tenant.slug}."))
