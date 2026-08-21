"""
Seed 4 demo Cases (+ServiceLines +ClaimSubmission, all Acknowledged) that
exercise every branch of the reconciliation agent (WP-79...86) so the
Postman guide (backend/postman/RECONCILIATION_TESTING.md) has real UUIDs to
hit. Mirrors the exact fixture recipe used by
apps/reconciliation/tests.py::ReconciliationAgentTests, and is idempotent
(get_or_create throughout) so it can be re-run safely.

No GraduationCell is created, so the agent stays in the default Shadow mode
and nothing auto-posts/auto-flags -- every step must be driven manually via
the API, which is the point of a manual Postman walkthrough.

Usage: python manage.py seed_recon_demo
"""
from __future__ import annotations

from decimal import Decimal

import jwt
from django.conf import settings
from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claim_submission.models import ClaimSubmission
from apps.claims.models import Case, Coverage, DenialCode, DictCpt, Patient, Payer, ServiceLine
from apps.common.enums import AgentDecisionValue, AgentMode, DenialFamily, RiskLevel, SubmissionStatus, VisitType
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import ConsultationNote, Encounter, Visit
from apps.reconciliation.services import ingest_remittance, run_reconciliation


class Command(BaseCommand):
    help = "Seed 4 demo reconciliation Cases (matched / underpaid / write-off / unmatched) for Postman testing."

    def add_arguments(self, parser):
        # Re-running with the same prefix reuses the existing Cases, which by
        # then carry the state of whatever you already posted/flagged. Pass a
        # new prefix for a clean walkthrough (deleting the old Cases cascades
        # into audit_event, which medexa_app may not delete from).
        parser.add_argument(
            "--prefix",
            default="DEMO",
            help="case_ref prefix, e.g. --prefix RUN2 seeds RUN2-MATCHED... (default: DEMO)",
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

        payer, _ = Payer.objects.get_or_create(payer_code="DAMAN", defaults={"name": "Daman"})
        cpt, _ = DictCpt.objects.get_or_create(code="99213", defaults={"description": "Office visit"})
        DenialCode.objects.get_or_create(
            code="CO-151", defaults={"description": "Genuine underpayment", "family": DenialFamily.CODE}
        )
        DenialCode.objects.get_or_create(
            code="CO-45", defaults={"description": "Contractual write-off", "family": DenialFamily.PRCE}
        )

        patient, created = Patient.objects.get_or_create(tenant=tenant, mrn="MRN-RECON-DEMO")
        if created:
            patient.set_emirates_id("784-1990-1111111-9")
            patient.set_full_name("Recon Demo Patient")
            patient.save()

        coverage, created = Coverage.objects.get_or_create(tenant=tenant, patient=patient, payer=payer)
        if created:
            coverage.set_member_id("MEMBER-DEMO-1")
            coverage.save()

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

        def make_case(case_ref: str, *, service_lines: int, net_aed: str):
            case, created = Case.objects.get_or_create(
                tenant=tenant,
                case_ref=case_ref,
                defaults=dict(
                    patient=patient,
                    coverage=coverage,
                    visit=visit,
                    consultation_note=note,
                    payer=payer,
                    service_summary="OPD consultation (recon demo)",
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
                    description="Office visit",
                    net_aed=Decimal(net_aed),
                    clinician_id="DR-DEMO",
                    requested_amount_aed=Decimal(net_aed),
                )
                for _ in range(service_lines)
            ]
            submission = ClaimSubmission.objects.create(
                tenant=tenant,
                case=case,
                # Reconciliation's per-claim views (post-payment, flag-variance,
                # exceptions, ...) look up the remittance via
                # claim_submission.claim_id == case.case_ref (views._remittance_for_claim);
                # the production handoff (apps/claim_submission/services.py) sets
                # this the same way, so demo data must match it exactly.
                claim_id=case_ref,
                payer=payer,
                gross_aed=Decimal(net_aed) * service_lines,
                net_aed=Decimal(net_aed) * service_lines,
            )
            return case, lines, submission

        demo_cases = [
            (
                f"{prefix}-MATCHED",
                1,
                "150.00",
                "Clean match -> click 'Post payment' in the UI",
                lambda ln: [{"activity_id": ln[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "150.00"}],
            ),
            (
                f"{prefix}-UNDERPAID",
                1,
                "250.00",
                "Genuine underpayment (CO-151) -> click 'Flag variance' in the UI",
                lambda ln: [
                    {
                        "activity_id": ln[0].activity_id,
                        "net_aed": "250.00",
                        "payment_amount_aed": "200.00",
                        "denial_code": "CO-151",
                    }
                ],
            ),
            (
                f"{prefix}-WRITEOFF",
                1,
                "450.00",
                "Contractual write-off -> click 'Flag variance', confirm it does NOT route to appeal",
                lambda ln: [
                    {
                        "activity_id": ln[0].activity_id,
                        "net_aed": "450.00",
                        "payment_amount_aed": "400.00",
                        "adjustment_reason": "contractual_obligation",
                    }
                ],
            ),
            (
                f"{prefix}-UNMATCHED",
                2,
                "100.00",
                "Extra + missing remit line -> click 'Investigate' in the UI",
                lambda ln: [
                    {"activity_id": ln[0].activity_id, "net_aed": "100.00", "payment_amount_aed": "100.00"},
                    {"activity_id": "99", "net_aed": "50.00", "payment_amount_aed": "50.00"},
                ],
            ),
        ]

        self.stdout.write(self.style.MIGRATE_HEADING("Reconciliation demo cases"))
        self.stdout.write(f"{'case_ref':<16} {'case_id (UUID)':<38} {'status':<12} next step")
        for case_ref, n_lines, net_aed, purpose, build_lines in demo_cases:
            case, lines, submission = make_case(case_ref, service_lines=n_lines, net_aed=net_aed)
            remittance = ingest_remittance(
                {
                    "claim_ref": submission.claim_id,
                    "payment_reference": f"ERA-{case_ref}",
                    "lines": build_lines(lines),
                },
                tenant=tenant,
            )
            # Shadow mode: never auto-posts/auto-flags, so the UI action (Post
            # payment / Flag variance / Investigate) is left for you to click.
            result = run_reconciliation(remittance, mode=AgentMode.SHADOW)
            self.stdout.write(
                f"{case_ref:<16} {str(case.id):<38} {result['status']:<12} {purpose}"
            )

        self.stdout.write("")
        self.stdout.write(
            "Use the case_id (UUID) above as {claim_id} in "
            "/api/claim/{claim_id}/reconciliation/... routes. See backend/postman/RECONCILIATION_TESTING.md."
        )

        # RLS (§3.8.3) hides every tenant-scoped row from an anonymous request
        # (TenantContextMiddleware resets app.tenant_id to the null sentinel on
        # every request; only CognitoJWTAuthentication resolving a Bearer token
        # sets it back). Mint a local HS256 JWT for this tenant so Postman can
        # actually see the rows above, whether or not AUTH_REQUIRED is set.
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
