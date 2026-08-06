"""
Seed reconciliation REGULATORY/payer rules + mock ERA runs against existing claims.

Usage:
  python manage.py seed_reconciliation_mock
  python manage.py seed_reconciliation_mock --claim-number CLM-DEMO-...
"""

from __future__ import annotations

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.claims.models import Claim, Payer
from apps.reconciliation import mock_era
from apps.reconciliation.services import run_reconciliation
from apps.rules.models import Rule


RECON_RULES = [
    dict(
        rule_code="REG-DHPO-R01",
        rule_type=Rule.RuleType.REGULATORY,
        workflow_step=Rule.WorkflowStep.RECONCILIATION,
        payer_code=None,
        code=None,
        name="DHPO: zero-pay remittance lines must carry a denial/adjustment code",
        condition_json={"requires_denial_code_on_zero_pay": True},
        action=Rule.Action.FLAG,
        severity=Rule.Severity.HIGH,
        source=Rule.Source.ECLAIMLINK,
    ),
    dict(
        rule_code="REG-DHA-R02",
        rule_type=Rule.RuleType.REGULATORY,
        workflow_step=Rule.WorkflowStep.RECONCILIATION,
        payer_code=None,
        code=None,
        name="DHA: CO-45 / contractual obligation short-pays are allowable write-offs",
        condition_json={
            "denial_code_in": ["CO-45", "CO-42", "PR-45", "OA-23"],
            "treat_match_as_pass": True,
        },
        action=Rule.Action.FLAG,
        severity=Rule.Severity.MEDIUM,
        source=Rule.Source.ECLAIMLINK,
    ),
    dict(
        rule_code="REG-NABIDH-R03",
        rule_type=Rule.RuleType.REGULATORY,
        workflow_step=Rule.WorkflowStep.RECONCILIATION,
        payer_code=None,
        code=None,
        name="NABIDH: remittance must resolve to an active coverage-linked claim",
        condition_json={"requires_coverage": True, "coverage_status_in": ["active"]},
        action=Rule.Action.BLOCK,
        severity=Rule.Severity.CRITICAL,
        source=Rule.Source.ECLAIMLINK,
    ),
    dict(
        rule_code="DAM-R-ADD-01",
        rule_type=Rule.RuleType.MEDEXA,
        workflow_step=Rule.WorkflowStep.RECONCILIATION,
        payer_code="DAMAN",
        code="97110",
        name="Daman: CO-45 on physio short-pay ≤15% is contractual (on top of DHA)",
        condition_json={
            "denial_code_in": ["CO-45"],
            "max_short_pay_pct": 0.15,
            "treat_match_as_pass": True,
        },
        action=Rule.Action.FLAG,
        severity=Rule.Severity.LOW,
        source=Rule.Source.MANUAL,
    ),
    dict(
        rule_code="SUK-R-UNQ-01",
        rule_type=Rule.RuleType.MEDEXA,
        workflow_step=Rule.WorkflowStep.RECONCILIATION,
        payer_code="SUKOON",
        code="27447",
        name="Sukoon: CO-50 zero-pay on TKR is appealable medical-necessity denial",
        condition_json={
            "denial_code_in": ["CO-50"],
            "inferred_reason_in": ["denied"],
            "treat_match_as_pass": True,
        },
        action=Rule.Action.FLAG,
        severity=Rule.Severity.HIGH,
        source=Rule.Source.MANUAL,
    ),
]


def seed_recon_rules():
    payers = {p.code: p for p in Payer.objects.all()}
    created = 0
    for spec in RECON_RULES:
        _, was = Rule.objects.get_or_create(
            rule_code=spec["rule_code"],
            effective_to__isnull=True,
            defaults=dict(
                name=spec["name"],
                rule_type=spec["rule_type"],
                workflow_step=spec["workflow_step"],
                payer=payers.get(spec["payer_code"]) if spec["payer_code"] else None,
                code_system=Rule.CodeSystem.CPT if spec["code"] else "",
                code=spec["code"],
                condition_json=spec["condition_json"],
                action=spec["action"],
                severity=spec["severity"],
                source=spec["source"],
                status=Rule.Status.ACTIVE,
                is_active=True,
            ),
        )
        if was:
            created += 1
    return created


class Command(BaseCommand):
    help = "Seed recon rules and run mock ERA scenarios against claims."

    def add_arguments(self, parser):
        parser.add_argument(
            "--claim-number",
            default="",
            help="Limit mock runs to one claim_number (still seeds rules).",
        )

    @transaction.atomic
    def handle(self, *args, **options):
        n_rules = seed_recon_rules()
        self.stdout.write(self.style.SUCCESS(f"Recon rules ready (+{n_rules} new)."))

        claim_number = options["claim_number"]
        qs = Claim.objects.select_related("payer", "organization").order_by("-id")
        if claim_number:
            qs = qs.filter(claim_number=claim_number)

        # Prefer adjudicated/submitted/reconciled-path claims; fall back to any
        claims = list(
            qs.filter(
                status__in=(
                    Claim.Status.SUBMITTED,
                    Claim.Status.ADJUDICATED,
                    Claim.Status.UNDERPAID,
                    Claim.Status.RECONCILED,
                    Claim.Status.APPROVED,
                    Claim.Status.PREAUTH_DONE,
                )
            )[:8]
        )
        if not claims:
            claims = list(qs[:5])
        if not claims:
            self.stderr.write("No claims found. Run seed_demo_data first.")
            return

        scenarios = []
        for i, claim in enumerate(claims):
            payer = claim.payer.code if claim.payer_id else "DAMAN"
            line = claim.lines.first()
            cpt = line.cpt_code if line else "99213"
            billed = str(line.billed_amount) if line else "150.00"
            kind = i % 5
            if kind == 0:
                payload = mock_era.era_full_payment(
                    claim_number=claim.claim_number, payer_code=payer, cpt=cpt, billed=billed
                )
            elif kind == 1:
                paid = str(max(float(billed) * 0.87, 1))
                payload = mock_era.era_contractual_short(
                    claim_number=claim.claim_number,
                    payer_code=payer,
                    cpt=cpt,
                    billed=billed,
                    paid=paid,
                )
            elif kind == 2:
                payload = mock_era.era_denied_line(
                    claim_number=claim.claim_number, payer_code=payer, cpt=cpt, billed=billed
                )
            elif kind == 3:
                paid = str(max(float(billed) * 0.4, 1))
                payload = mock_era.era_genuine_underpay(
                    claim_number=claim.claim_number,
                    payer_code=payer,
                    cpt=cpt,
                    billed=billed,
                    paid=paid,
                )
            else:
                paid = str(max(float(billed) * 0.5, 1))
                payload = mock_era.era_ambiguous(
                    claim_number=claim.claim_number,
                    payer_code=payer,
                    cpt=cpt,
                    billed=billed,
                    paid=paid,
                )
            # Unique remittance numbers per claim
            payload["remittance_number"] = f"{payload['remittance_number']}-{claim.id}"
            result = run_reconciliation(claim=claim, payload=payload)
            scenarios.append((claim.claim_number, result.get("decision"), result.get("payment_status")))
            self.stdout.write(
                f"  {claim.claim_number}: decision={result.get('decision')} "
                f"payment_status={result.get('payment_status')}"
            )

        # One unmatched ERA (needs an org from first claim's payer)
        try:
            unmatched = mock_era.era_unmatched(payer_code=claims[0].payer.code)
            unmatched["remittance_number"] = f"ERA-UNMATCHED-SEED-{claims[0].organization_id}"
            from apps.reconciliation.services import ingest_remittance, match_remittance

            rem = ingest_remittance(unmatched, organization=claims[0].organization)
            rem = match_remittance(rem)
            self.stdout.write(f"  unmatched ERA: status={rem.status} ref={rem.claim_ref}")
        except Exception as exc:
            self.stderr.write(f"  unmatched ERA skipped: {exc}")

        self.stdout.write(self.style.SUCCESS(f"Ran {len(scenarios)} mock remittance scenarios."))
