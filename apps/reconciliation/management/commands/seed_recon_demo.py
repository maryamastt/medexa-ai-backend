"""
Seed ~20 Acknowledged demo claims so the reconciliation worklist looks like a
real AR queue: matched (post payment), genuine underpayment / short-paid /
contractual write-off (flag variance), and unmatched (investigate).

Keeps the original Postman names ({prefix}-MATCHED / UNDERPAID / WRITEOFF /
UNMATCHED) as the first of each type.

Usage:
  python manage.py seed_recon_demo
  python manage.py seed_recon_demo --reset          # wipe recon-demo remittances first
  python manage.py seed_recon_demo --prefix RUN3 --reset
"""
from __future__ import annotations

from decimal import Decimal

import jwt
from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claim_submission.models import ClaimSubmission
from apps.claims.models import Case, Coverage, DenialCode, DictCpt, Patient, Payer, ServiceLine
from apps.common.enums import AgentDecisionValue, AgentMode, DenialFamily, RiskLevel, SubmissionStatus, VisitType
from apps.common.tenancy import set_tenant_context
from apps.denials.models import Appeal, DenialCase
from apps.encounters.models import ConsultationNote, Encounter, Visit
from apps.reconciliation.models import Reconciliation, ReconException, RemitLine, Remittance, Variance
from apps.reconciliation.services import ingest_remittance, run_reconciliation

# 20 claims: 6 matched, 10 flag-variance (8 genuine + 2 short-paid), 2 write-off, 2 unmatched.
_PEOPLE = [
    ("Fatima Al Mansouri", "DAMAN", "99213", "Office visit"),
    ("Ahmed Al Suwaidi", "ENAYA", "99214", "Established patient visit"),
    ("Mariam Al Balushi", "SUKOON", "73721", "MRI knee without contrast"),
    ("Khalid Al Hosani", "NEURON", "70553", "MRI brain with and without contrast"),
    ("Aisha Al Zaabi", "NEXTCARE", "45378", "Diagnostic colonoscopy"),
    ("Yousef Al Shamsi", "DAMAN", "93306", "Echocardiography complete"),
    ("Noora Al Mazrouei", "ENAYA", "99213", "Office visit"),
    ("Salem Al Mehiri", "DAMAN", "73721", "MRI knee without contrast"),
    ("Shaikha Al Qassimi", "NEURON", "99214", "Established patient visit"),
    ("Rashid Al Falasi", "SUKOON", "70553", "MRI brain with and without contrast"),
    ("Maitha Al Rumaithi", "ENAYA", "45378", "Diagnostic colonoscopy"),
    ("Hamad Al Muhairi", "NEXTCARE", "93306", "Echocardiography complete"),
    ("Latifa Al Mansoori", "DAMAN", "99213", "Office visit"),
    ("Tariq Al Nuaimi", "SUKOON", "73721", "MRI knee without contrast"),
    ("Alia Al Junaibi", "NEURON", "99214", "Established patient visit"),
    ("Mansour Al Ali", "ENAYA", "70553", "MRI brain with and without contrast"),
    ("Wadha Al Dhaheri", "DAMAN", "45378", "Diagnostic colonoscopy"),
    ("Hassan Al Farsi", "NEXTCARE", "93306", "Echocardiography complete"),
    ("Reem Al Hashimi", "NEURON", "99213", "Office visit"),
    ("Saif Al Dhaheri", "SUKOON", "73721", "MRI knee without contrast"),
]


def _specs(prefix: str):
    """(case_ref, billed, paid, kind, purpose). kind: match|under|short|write|unmatch."""
    names = {
        "match": f"{prefix}-MATCHED",
        "under": f"{prefix}-UNDERPAID",
        "write": f"{prefix}-WRITEOFF",
        "unmatch": f"{prefix}-UNMATCHED",
    }
    rows = [
        (names["match"], "150.00", "150.00", "match", "Clean match -> Post payment"),
        (f"{prefix}-MATCHED-02", "470.00", "470.00", "match", "Clean match -> Post payment"),
        (f"{prefix}-MATCHED-03", "820.00", "820.00", "match", "Clean match -> Post payment"),
        (f"{prefix}-MATCHED-04", "1320.00", "1320.00", "match", "Clean match -> Post payment"),
        (f"{prefix}-MATCHED-05", "1980.00", "1980.00", "match", "Clean match -> Post payment"),
        (f"{prefix}-MATCHED-06", "3110.00", "3110.00", "match", "Clean match -> Post payment"),
        (names["under"], "250.00", "200.00", "under", "Genuine underpayment (CO-151) -> Flag variance"),
        (f"{prefix}-UNDER-02", "3450.00", "2760.00", "under", "Genuine underpayment (CO-151) -> Flag variance"),
        (f"{prefix}-UNDER-03", "2240.00", "1790.00", "under", "Genuine underpayment (CO-151) -> Flag variance"),
        (f"{prefix}-UNDER-04", "6300.00", "5040.00", "under", "Genuine underpayment (CO-151) -> Flag variance"),
        (f"{prefix}-UNDER-05", "4100.00", "3280.00", "under", "Genuine underpayment (AUTH-001) -> Flag variance"),
        (f"{prefix}-UNDER-06", "2760.00", "2208.00", "under", "Genuine underpayment (MNEC-003) -> Flag variance"),
        (f"{prefix}-UNDER-07", "890.00", "712.00", "under", "Genuine underpayment (CO-151) -> Flag variance"),
        (f"{prefix}-UNDER-08", "1560.00", "1248.00", "under", "Genuine underpayment (CO-151) -> Flag variance"),
        (f"{prefix}-SHORT-01", "380.00", "342.00", "short", "Short-paid, no denial code -> Flag variance"),
        (f"{prefix}-SHORT-02", "540.00", "486.00", "short", "Short-paid, no denial code -> Flag variance"),
        (names["write"], "450.00", "400.00", "write", "Contractual write-off -> Flag variance (no appeal)"),
        (f"{prefix}-WRITE-02", "2100.00", "1680.00", "write", "Contractual write-off -> Flag variance (no appeal)"),
        (names["unmatch"], "100.00", "100.00", "unmatch", "Extra + missing remit line -> Investigate"),
        (f"{prefix}-UNMATCH-02", "200.00", "200.00", "unmatch", "Extra + missing remit line -> Investigate"),
    ]
    return rows


class Command(BaseCommand):
    help = "Seed ~20 demo reconciliation claims (10+ ready to flag variance)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--prefix",
            default="DEMO",
            help="case_ref prefix (default: DEMO)",
        )
        parser.add_argument(
            "--reset",
            action="store_true",
            help="Delete all remittances/variances on the recon-demo tenant, then reseed.",
        )

    def handle(self, *args, **options):
        prefix = options["prefix"].strip().upper()
        tenant, _ = Tenant.objects.get_or_create(slug="recon-demo", defaults={"name": "Recon Demo Tenant"})
        set_tenant_context(tenant.id)

        reviewer, _ = AppUser.objects.get_or_create(
            email="recon.demo@medexa.local",
            defaults={
                "display_name": "Recon Demo Reviewer",
                "tenant": tenant,
                "cognito_sub": "local:recon-demo-reviewer",
            },
        )

        payers = {
            code: Payer.objects.get_or_create(payer_code=code, defaults={"name": name})[0]
            for code, name in (
                ("DAMAN", "Daman"),
                ("ENAYA", "ENAYA"),
                ("SUKOON", "Sukoon"),
                ("NEURON", "Neuron"),
                ("NEXTCARE", "NEXTCARE"),
            )
        }
        DenialCode.objects.get_or_create(
            code="CO-151", defaults={"description": "Genuine underpayment", "family": DenialFamily.CODE}
        )
        DenialCode.objects.get_or_create(
            code="CO-45", defaults={"description": "Contractual write-off", "family": DenialFamily.PRCE}
        )
        DenialCode.objects.get_or_create(
            code="AUTH-001", defaults={"description": "Prior approval required", "family": DenialFamily.AUTH}
        )
        DenialCode.objects.get_or_create(
            code="MNEC-003", defaults={"description": "Not clinically indicated", "family": DenialFamily.MNEC}
        )

        if options["reset"]:
            self._wipe_tenant(tenant)
            self.stdout.write(self.style.WARNING("Wiped recon-demo remittances / variances / denials."))

        specs = _specs(prefix)
        self.stdout.write(self.style.MIGRATE_HEADING("Reconciliation demo cases"))
        self.stdout.write(f"{'case_ref':<22} {'case_id (UUID)':<38} {'status':<12} next step")

        for i, (case_ref, billed, paid, kind, purpose) in enumerate(specs):
            full_name, payer_code, cpt_code, cpt_label = _PEOPLE[i]
            payer = payers[payer_code]
            cpt, _ = DictCpt.objects.get_or_create(code=cpt_code, defaults={"description": cpt_label})
            patient = self._patient(tenant, i, full_name)
            coverage = self._coverage(tenant, patient, payer, i)
            visit, encounter, note = self._clinical(tenant, patient, reviewer)
            n_lines = 2 if kind == "unmatch" else 1
            case, lines, submission = self._case(
                tenant,
                case_ref,
                patient,
                coverage,
                visit,
                note,
                payer,
                reviewer,
                cpt,
                cpt_label,
                billed,
                n_lines,
            )
            era_lines = self._era_lines(kind, lines, billed, paid)
            remittance = ingest_remittance(
                {
                    "claim_ref": submission.claim_id,
                    "payment_reference": f"ERA-{case_ref}",
                    "lines": era_lines,
                },
                tenant=tenant,
            )
            result = run_reconciliation(remittance, mode=AgentMode.SHADOW)
            self.stdout.write(
                f"{case_ref:<22} {str(case.id):<38} {result['status']:<12} {purpose}"
            )

        self.stdout.write("")
        self.stdout.write(
            "Use the case_id (UUID) as {claim_id} in "
            "/api/claim/{claim_id}/reconciliation/...  See backend/postman/RECONCILIATION_TESTING.md."
        )
        self.stdout.write("")
        if settings.JWT_SIGNING_SECRET:
            token = jwt.encode(
                {"sub": reviewer.cognito_sub, "email": reviewer.email, "custom:tenant_id": str(tenant.id)},
                settings.JWT_SIGNING_SECRET,
                algorithm="HS256",
            )
            self.stdout.write(self.style.MIGRATE_HEADING("Bearer token (required — RLS hides all rows without it)"))
            self.stdout.write(token)
            self.stdout.write("Send as header: Authorization: Bearer <token above>")
        else:
            self.stdout.write(
                self.style.WARNING(
                    "JWT_SIGNING_SECRET is not set — requests without a Cognito Bearer token "
                    "will not see any of the rows above (RLS)."
                )
            )

    def _wipe_tenant(self, tenant):
        with transaction.atomic():
            Variance.objects.filter(tenant=tenant).delete()
            ReconException.objects.filter(tenant=tenant).delete()
            Reconciliation.objects.filter(tenant=tenant).delete()
            RemitLine.objects.filter(tenant=tenant).delete()
            Remittance.objects.filter(tenant=tenant).delete()
            Appeal.objects.filter(tenant=tenant).delete()
            DenialCase.objects.filter(tenant=tenant).delete()

    def _patient(self, tenant, index: int, full_name: str) -> Patient:
        mrn = f"MRN-RC-{index + 1:02d}"
        patient, created = Patient.objects.get_or_create(tenant=tenant, mrn=mrn)
        if created:
            patient.set_emirates_id(f"784-198{index % 10}-1{index + 1:06d}-9")
            patient.set_full_name(full_name)
            patient.save()
        return patient

    def _coverage(self, tenant, patient, payer, index: int) -> Coverage:
        coverage, created = Coverage.objects.get_or_create(tenant=tenant, patient=patient, payer=payer)
        if created:
            coverage.set_member_id(f"MEMBER-RC-{index + 1:03d}")
            coverage.save()
        return coverage

    def _clinical(self, tenant, patient, reviewer):
        visit, _ = Visit.objects.get_or_create(
            tenant=tenant,
            patient=patient,
            facility_id="FAC-DEMO",
            defaults={
                "department": "OPD",
                "visit_type": VisitType.WALK_IN,
                "checked_in_at": timezone.now(),
                "checked_in_by": reviewer,
            },
        )
        encounter, _ = Encounter.objects.get_or_create(
            tenant=tenant,
            patient=patient,
            facility_id="FAC-DEMO",
            clinician_id="DR-DEMO",
            defaults={"start_at": timezone.now()},
        )
        note, _ = ConsultationNote.objects.get_or_create(tenant=tenant, visit=visit, encounter=encounter)
        return visit, encounter, note

    def _case(
        self,
        tenant,
        case_ref,
        patient,
        coverage,
        visit,
        note,
        payer,
        reviewer,
        cpt,
        cpt_label,
        net_aed,
        service_lines,
    ):
        case, created = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=case_ref,
            defaults=dict(
                patient=patient,
                coverage=coverage,
                visit=visit,
                consultation_note=note,
                payer=payer,
                service_summary=cpt_label,
                risk_level=RiskLevel.LOW,
                readiness_score=90,
                agent_decision=AgentDecisionValue.APPROVE,
                agent_explanation="ok",
                sla_minutes_remaining=100,
                submission_status=SubmissionStatus.ACKNOWLEDGED,
            ),
        )
        if not created:
            lines = list(case.service_lines.all())
            submission = case.claim_submissions.first()
            return case, lines, submission

        lines = [
            ServiceLine.objects.create(
                tenant=tenant,
                case=case,
                code=cpt,
                description=cpt_label,
                net_aed=Decimal(net_aed),
                clinician_id="DR-DEMO",
                requested_amount_aed=Decimal(net_aed),
            )
            for _ in range(service_lines)
        ]
        submission = ClaimSubmission.objects.create(
            tenant=tenant,
            case=case,
            claim_id=case_ref,
            payer=payer,
            gross_aed=Decimal(net_aed) * service_lines,
            net_aed=Decimal(net_aed) * service_lines,
        )
        return case, lines, submission

    def _era_lines(self, kind: str, lines, billed: str, paid: str):
        if kind == "unmatch":
            return [
                {"activity_id": lines[0].activity_id, "net_aed": billed, "payment_amount_aed": paid},
                {"activity_id": "99", "net_aed": "50.00", "payment_amount_aed": "50.00"},
            ]
        row = {
            "activity_id": lines[0].activity_id,
            "net_aed": billed,
            "payment_amount_aed": paid,
        }
        if kind == "under":
            billed_n = Decimal(billed)
            row["denial_code"] = "AUTH-001" if billed_n >= 4000 else "MNEC-003" if billed_n >= 2700 else "CO-151"
        elif kind == "write":
            row["adjustment_reason"] = "contractual_obligation"
            row["denial_code"] = "CO-45"
        return [row]
