"""
Seed a realistic Dubai/DHA-DHPO-NABIDH demo dataset across the full claims
workflow (encounter -> eligibility -> preauth -> rules -> human review ->
submission -> audit -> inbox) for meeting demos and presentations.

Reuses the real pipeline services wherever they exist (kickoff_eligibility_agent,
evaluate_rules/persist_rule_citations, derive_aggregate_action,
compute_approval_likelihood, claim_status_service, handoff_to_submission,
submit_claim_to_dhpo, submit_prior_auth, apply_auth_status_update) instead of
hand-writing agent decisions, so the seeded rule citations and claim statuses
are produced by the same code path production traffic uses.

Reference/config data (orgs, facilities, users, payers, agents, rules,
policies) is get_or_create'd so reruns don't hit unique-constraint errors on
Payer.code / Agent.agent_type / Rule.rule_code / User.email. Patients and
claims are additive: every run inserts a fresh, uniquely-suffixed batch.

Usage: python manage.py seed_demo_data
"""

from __future__ import annotations

import random
from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from apps.accounts.models import Emirate, Facility, Organization, OrganizationSettings, User
from apps.audit.models import AuditEvent
from apps.agents.models import Agent, AgentDecision, AgentRun, Divergence, HumanReview
from apps.claim_submission.services import handoff_to_submission, submit_claim_to_dhpo
from apps.claims.models import Claim, ClaimLine, Coverage, InboxItem, Patient, Payer
from apps.claims.services.eligibility_kickoff import kickoff_eligibility_agent
from apps.claims.services.status import claim_status_service
from apps.documents.models import Document
from apps.encounters.models import AttestedCode, Encounter, ProposedCode
from apps.eligibility.models import EligibilityCheck
from apps.preauth.models import PreAuthRequest, PriorAuthPolicy
from apps.preauth.services import (
    apply_review_sla,
    close_open_inbox_items,
    derive_aggregate_action,
    lookup_prior_auth_requirement,
    submit_prior_auth,
    upsert_inbox_item,
    upsert_preauth_inbox_item,
)
from apps.rules.citations import persist_rule_citations
from apps.rules.evaluation import evaluate_rules
from apps.rules.models import Rule, RuleCitation
from apps.rules.scoring import compute_approval_likelihood
from apps.rules.services import rules_for_step

UserModel = get_user_model()
RNG = random.Random(42)


# --------------------------------------------------------------------------
# Reference data
# --------------------------------------------------------------------------

ORG_SPECS = [
    dict(
        key="ALNOOR",
        name="Al Noor Medical Center Group",
        legal_name="Al Noor Medical Center Group LLC",
        license_number="DXB-CLN-55210",
        emirate=Emirate.DUBAI,
        city="Dubai",
        email="ops@alnoor.medexa.demo",
    ),
    dict(
        key="EFC",
        name="Emirates Family Clinics LLC",
        legal_name="Emirates Family Clinics LLC",
        license_number="SHJ-CLN-30144",
        emirate=Emirate.SHARJAH,
        city="Sharjah",
        email="ops@efc.medexa.demo",
    ),
]

FACILITY_SPECS = [
    dict(org="ALNOOR", name="Al Noor Jumeirah Outpatient Center", code="JUM-OPD", city="Dubai"),
    dict(org="ALNOOR", name="Al Noor Downtown Diagnostics", code="DXB-DT", city="Dubai"),
    dict(org="ALNOOR", name="Al Noor Marina Day Surgery", code="MAR-DS", city="Dubai"),
    dict(org="EFC", name="Emirates Family Clinic - Sharjah", code="SHJ-FC", city="Sharjah"),
    dict(org="EFC", name="Emirates Family Clinic - Ajman", code="AJM-FC", city="Ajman"),
]

USER_SPECS = [
    dict(org="ALNOOR", email="ahmed.admin@alnoor.medexa.demo", name="Ahmed Al Falasi", role=User.Role.ADMIN, staff=True),
    dict(org="ALNOOR", email="mariam.admin@alnoor.medexa.demo", name="Mariam Al Zaabi", role=User.Role.ADMIN, staff=True),
    dict(org="ALNOOR", email="sara.reviewer@alnoor.medexa.demo", name="Sara Reviewer", role=User.Role.REVIEWER),
    dict(org="ALNOOR", email="khalid.reviewer@alnoor.medexa.demo", name="Khalid Reviewer", role=User.Role.REVIEWER),
    dict(org="ALNOOR", email="layla.clinician@alnoor.medexa.demo", name="Dr. Layla Hassan", role=User.Role.CLINICIAN),
    dict(org="ALNOOR", email="omar.clinician@alnoor.medexa.demo", name="Dr. Omar Nabil", role=User.Role.CLINICIAN),
    dict(org="ALNOOR", email="huda.auditor@alnoor.medexa.demo", name="Huda Auditor", role=User.Role.AUDITOR),
    dict(org="EFC", email="yousef.admin@efc.medexa.demo", name="Yousef Al Marri", role=User.Role.ADMIN, staff=True),
    dict(org="EFC", email="noura.reviewer@efc.medexa.demo", name="Noura Reviewer", role=User.Role.REVIEWER),
    dict(org="EFC", email="fahad.reviewer@efc.medexa.demo", name="Fahad Reviewer", role=User.Role.REVIEWER),
    dict(org="EFC", email="aisha.clinician@efc.medexa.demo", name="Dr. Aisha Rahman", role=User.Role.CLINICIAN),
    dict(org="EFC", email="bilal.auditor@efc.medexa.demo", name="Bilal Auditor", role=User.Role.AUDITOR),
]

PAYER_SPECS = [
    dict(code="DAMAN", name="Daman", sla=240, appr=0.82, den=0.11),
    dict(code="ENAYA", name="ENAYA", sla=180, appr=0.76, den=0.16),
    dict(code="SUKOON", name="Sukoon", sla=240, appr=0.79, den=0.13),
    dict(code="NEXTCARE", name="NEXTCARE", sla=300, appr=0.71, den=0.19),
    dict(code="NEURON", name="Neuron", sla=240, appr=0.74, den=0.15),
]

AGENT_SPECS = [
    (Agent.AgentType.ELIGIBILITY, "Eligibility Agent"),
    (Agent.AgentType.PREAUTH, "Pre-Authorization Agent"),
    (Agent.AgentType.SUBMISSION, "Claim Submission Agent"),
    (Agent.AgentType.RECONCILIATION, "Reconciliation Agent"),
    (Agent.AgentType.DENIAL_APPEAL, "Denial Appeal Agent"),
]

# CPT catalog: clinically-plausible procedure/diagnosis pairing + pre-auth gate.
CPT_CATALOG = {
    "99213": dict(desc="Office visit, established patient, low complexity", icd="Z00.00", icd_desc="Routine general medical exam", price=150, policy=PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED),
    "99214": dict(desc="Office visit, established patient, moderate complexity", icd="E11.9", icd_desc="Type 2 diabetes mellitus without complications", price=250, policy=PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED),
    "97110": dict(desc="Therapeutic exercises", icd="M25.512", icd_desc="Pain in left shoulder", price=150, policy=PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED),
    "20610": dict(desc="Arthrocentesis, major joint", icd="M17.11", icd_desc="Unilateral primary osteoarthritis, right knee", price=600, policy=PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED),
    "62311": dict(desc="Epidural injection, lumbar", icd="M54.5", icd_desc="Low back pain", price=1800, policy=PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE),
    "70551": dict(desc="MRI brain without contrast", icd="R51.9", icd_desc="Headache, unspecified", price=1200, policy=PriorAuthPolicy.PreAuthRequired.REQUIRED),
    "27447": dict(desc="Total knee arthroplasty", icd="M17.11", icd_desc="Unilateral primary osteoarthritis, right knee", price=18000, policy=PriorAuthPolicy.PreAuthRequired.REQUIRED),
    "43644": dict(desc="Laparoscopic gastric bypass", icd="E66.01", icd_desc="Morbid obesity due to excess calories", price=35000, policy=PriorAuthPolicy.PreAuthRequired.REQUIRED),
    "90837": dict(desc="Psychotherapy, 60 minutes", icd="F41.1", icd_desc="Generalized anxiety disorder", price=300, policy=PriorAuthPolicy.PreAuthRequired.CONDITIONAL),
    "59400": dict(desc="Maternity global package (routine)", icd="Z34.90", icd_desc="Supervision of normal pregnancy, unspecified", price=8000, policy=PriorAuthPolicy.PreAuthRequired.REQUIRED),
}

# Dubai/DHA-DHPO-NABIDH regulatory + payer-stacked + learned rule set. Payer
# rules are either unique (no regulatory rule covers that CPT) or additive on
# top of a regulatory rule for the same CPT -- never a standalone contradiction
# for an area DHA/DHPO/NABIDH already governs.
RULE_SPECS = [
    dict(rule_code="REG-DHA-001", rule_type=Rule.RuleType.REGULATORY, workflow_step=Rule.WorkflowStep.PREAUTH,
         payer_code=None, code="70551", name="DHA: MRI brain requires an attached clinical justification note",
         condition_json={"required_documents": ["clinical justification note"]},
         action=Rule.Action.FLAG, severity=Rule.Severity.HIGH, source=Rule.Source.ECLAIMLINK),
    dict(rule_code="REG-DHPO-002", rule_type=Rule.RuleType.REGULATORY, workflow_step=Rule.WorkflowStep.PREAUTH,
         payer_code=None, code="27447", name="DHPO: total knee replacement needs mandatory pre-auth plus a radiology report",
         condition_json={"required_documents": ["radiology report"], "requires_coverage": True},
         action=Rule.Action.BLOCK, severity=Rule.Severity.CRITICAL, source=Rule.Source.ECLAIMLINK),
    dict(rule_code="REG-NABIDH-003", rule_type=Rule.RuleType.REGULATORY, workflow_step=Rule.WorkflowStep.ELIGIBILITY,
         payer_code=None, code=None, name="NABIDH: cross-facility record linkage requires an active coverage record",
         condition_json={"coverage_status_in": ["active"]},
         action=Rule.Action.BLOCK, severity=Rule.Severity.CRITICAL, source=Rule.Source.ECLAIMLINK),
    # NOTE: checked at ELIGIBILITY (not SUBMISSION) because that's the only
    # workflow step the current pipeline actually runs evaluate_rules() at
    # before a dedicated submission-time rule check exists (see DHPO wire-up
    # plan) -- a deliberate simplification so these two rules are exercised.
    dict(rule_code="REG-DHA-004", rule_type=Rule.RuleType.REGULATORY, workflow_step=Rule.WorkflowStep.ELIGIBILITY,
         payer_code=None, code="97110", name="DHA: physiotherapy sessions require a documented musculoskeletal diagnosis",
         condition_json={"requires_icd": True},
         action=Rule.Action.FLAG, severity=Rule.Severity.MEDIUM, source=Rule.Source.ECLAIMLINK),
    dict(rule_code="REG-DHPO-005", rule_type=Rule.RuleType.REGULATORY, workflow_step=Rule.WorkflowStep.ELIGIBILITY,
         payer_code=None, code=None, name="DHPO: claims cannot be submitted without an active linked coverage record",
         condition_json={"requires_coverage": True, "coverage_status_in": ["active"]},
         action=Rule.Action.BLOCK, severity=Rule.Severity.MEDIUM, source=Rule.Source.ECLAIMLINK),
    dict(rule_code="MDX-GLB-001", rule_type=Rule.RuleType.MEDEXA, workflow_step=Rule.WorkflowStep.ELIGIBILITY,
         payer_code=None, code=None, name="Medexa: claim must carry a diagnosis code supporting medical necessity",
         condition_json={"requires_icd": True},
         action=Rule.Action.BLOCK, severity=Rule.Severity.CRITICAL, source=Rule.Source.MANUAL),
    dict(rule_code="MDX-GLB-002", rule_type=Rule.RuleType.MEDEXA, workflow_step=Rule.WorkflowStep.ELIGIBILITY,
         payer_code=None, code=None, name="Medexa: encounter must have an attached clinical note before eligibility clears",
         condition_json={"required_documents": ["clinical note"]},
         action=Rule.Action.FLAG, severity=Rule.Severity.LOW, source=Rule.Source.MANUAL),
    dict(rule_code="DAM-UNQ-001", rule_type=Rule.RuleType.MEDEXA, workflow_step=Rule.WorkflowStep.PREAUTH,
         payer_code="DAMAN", code="43644", name="Daman: bariatric surgery requires a dietician consult note within 6 months",
         condition_json={"required_documents": ["dietician consult note"]},
         action=Rule.Action.BLOCK, severity=Rule.Severity.HIGH, source=Rule.Source.MANUAL),
    dict(rule_code="NEU-UNQ-002", rule_type=Rule.RuleType.MEDEXA, workflow_step=Rule.WorkflowStep.PREAUTH,
         payer_code="NEURON", code="90837", name="Neuron: psychotherapy sessions require a case-manager assignment note after session 5",
         condition_json={"required_documents": ["case manager assignment note"]},
         action=Rule.Action.FLAG, severity=Rule.Severity.MEDIUM, source=Rule.Source.MANUAL),
    dict(rule_code="NEX-UNQ-003", rule_type=Rule.RuleType.MEDEXA, workflow_step=Rule.WorkflowStep.PREAUTH,
         payer_code="NEXTCARE", code="59400", name="NEXTCARE: maternity package requires a network hospital confirmation letter",
         condition_json={"required_documents": ["network hospital confirmation letter"]},
         action=Rule.Action.FLAG, severity=Rule.Severity.MEDIUM, source=Rule.Source.MANUAL),
    dict(rule_code="DAM-ADD-004", rule_type=Rule.RuleType.MEDEXA, workflow_step=Rule.WorkflowStep.PREAUTH,
         payer_code="DAMAN", code="70551", name="Daman: MRI pre-auth additionally needs a Daman portal reference (on top of DHA)",
         condition_json={"required_documents": ["daman portal reference"]},
         action=Rule.Action.FLAG, severity=Rule.Severity.MEDIUM, source=Rule.Source.MANUAL),
    dict(rule_code="SUK-ADD-005", rule_type=Rule.RuleType.MEDEXA, workflow_step=Rule.WorkflowStep.PREAUTH,
         payer_code="SUKOON", code="27447", name="Sukoon: TKR pre-auth additionally needs an orthopedic second-opinion letter (on top of DHPO)",
         condition_json={"required_documents": ["orthopedic second opinion letter"]},
         action=Rule.Action.BLOCK, severity=Rule.Severity.HIGH, source=Rule.Source.MANUAL),
    dict(rule_code="LRN-001", rule_type=Rule.RuleType.MEDEXA, workflow_step=Rule.WorkflowStep.PREAUTH,
         payer_code="DAMAN", code="90837", name="Learned: Daman same-day office visit + psychotherapy needs a modifier-25 justification note",
         condition_json={"required_documents": ["modifier 25 justification note"]},
         action=Rule.Action.FLAG, severity=Rule.Severity.MEDIUM, source=Rule.Source.DIVERGENCE,
         status=Rule.Status.ACTIVE, scenario_key="daman_same_day_em_psych", support_count=6),
    dict(rule_code="LRN-002", rule_type=Rule.RuleType.MEDEXA, workflow_step=Rule.WorkflowStep.PREAUTH,
         payer_code="NEXTCARE", code="97110", name="Learned: NEXTCARE renews physio pre-auth after 10 sessions, not 12",
         condition_json={"required_documents": ["physio session log"]},
         action=Rule.Action.FLAG, severity=Rule.Severity.LOW, source=Rule.Source.DIVERGENCE,
         status=Rule.Status.PENDING, scenario_key="nextcare_physio_renewal_10", support_count=3),
    dict(rule_code="LRN-003", rule_type=Rule.RuleType.MEDEXA, workflow_step=Rule.WorkflowStep.PREAUTH,
         payer_code="SUKOON", code="43644", name="Learned: Sukoon accepts a bariatric dietician note within 90 days, tighter than the 6-month global norm",
         condition_json={"required_documents": ["dietician consult note"]},
         action=Rule.Action.WARN, severity=Rule.Severity.LOW, source=Rule.Source.DIVERGENCE,
         status=Rule.Status.ACTIVE, scenario_key="sukoon_bariatric_note_90d", support_count=8),
]

FIRST_NAMES_F = ["Fatima", "Mariam", "Noor", "Aisha", "Hessa", "Shamma", "Alia", "Reem", "Salama", "Maitha", "Latifa", "Amna"]
FIRST_NAMES_M = ["Omar", "Hassan", "Khalid", "Rashid", "Saeed", "Ahmed", "Sultan", "Majid", "Salem", "Tariq", "Faisal", "Zayed", "Yousef"]
LAST_NAMES = ["Al Mansouri", "Al Suwaidi", "Al Kaabi", "Al Zaabi", "Al Falasi", "Al Marri", "Al Nuaimi", "Al Shamsi", "Al Hashimi", "Al Qasimi", "Al Rashidi", "Al Blooshi", "Al Jaberi"]
NATIONALITIES = ["AE", "AE", "AE", "EG", "IN", "PK", "PH", "GB"]


def _bibliography(rule: Rule) -> dict:
    """Derive RuleCitation title/reference/url/excerpt from a rule (no duplicated text)."""
    if rule.source == Rule.Source.ECLAIMLINK:
        title = "DHA/DHPO/NABIDH eClaimLink Circular"
        reference = f"eClaimLink Circular - {rule.rule_code}"
        url = f"https://eclaimlink.ae/circulars/{rule.rule_code.lower()}"
    elif rule.source == Rule.Source.DIVERGENCE:
        title = "Medexa Learned Rule (from resolved divergence)"
        reference = f"Learned - scenario:{rule.scenario_key or rule.rule_code}"
        url = ""
    else:
        payer_label = rule.payer.name if rule.payer_id else "Medexa Global"
        title = f"{payer_label} Provider Policy Manual"
        reference = f"{payer_label} Policy - {rule.rule_code}"
        url = ""
    return {"title": title, "reference": reference, "url": url, "excerpt": rule.name}


class Command(BaseCommand):
    help = "Seed a realistic Dubai claims-workflow demo dataset (additive; reference data get_or_create'd)."

    def handle(self, *args, **options):
        with transaction.atomic():
            summary = seed_all(stdout=self.stdout, style=self.style)
        self.stdout.write(self.style.SUCCESS("\nDemo data seeded."))
        for k, v in summary.items():
            self.stdout.write(f"  {k}: {v}")


# --------------------------------------------------------------------------
# Reference-data builders (get_or_create -- safe to rerun)
# --------------------------------------------------------------------------

def _get_or_create_orgs():
    orgs = {}
    for spec in ORG_SPECS:
        org, _ = Organization.objects.get_or_create(
            name=spec["name"],
            defaults=dict(
                legal_name=spec["legal_name"],
                license_number=spec["license_number"],
                trade_license_expiry=date(2027, 12, 31),
                emirate=spec["emirate"],
                market="AE",
                country="AE",
                city=spec["city"],
                email=spec["email"],
                is_active=True,
            ),
        )
        OrganizationSettings.objects.get_or_create(
            organization=org,
            defaults=dict(default_agent_mode="assist", auto_approve_threshold=0.96),
        )
        orgs[spec["key"]] = org
    return orgs


def _get_or_create_facilities(orgs):
    facilities = {}
    for spec in FACILITY_SPECS:
        fac, _ = Facility.objects.get_or_create(
            organization=orgs[spec["org"]],
            code=spec["code"],
            defaults=dict(name=spec["name"], city=spec["city"], is_active=True),
        )
        facilities.setdefault(spec["org"], []).append(fac)
    return facilities


def _get_or_create_users(orgs, facilities):
    users = {"admin": [], "reviewer": [], "clinician": [], "auditor": []}
    for spec in USER_SPECS:
        user, created = UserModel.objects.get_or_create(
            email=spec["email"],
            defaults=dict(
                full_name=spec["name"],
                organization=orgs[spec["org"]],
                facility=facilities[spec["org"]][0],
                role=spec["role"],
                is_staff=spec.get("staff", False),
                auth_provider=User.AuthProvider.EMAIL,
            ),
        )
        if created:
            user.set_password("demo12345")
            user.save(update_fields=["password"])
        bucket = {User.Role.ADMIN: "admin", User.Role.REVIEWER: "reviewer",
                  User.Role.CLINICIAN: "clinician", User.Role.AUDITOR: "auditor"}[spec["role"]]
        users[bucket].append(user)
    return users


def _get_or_create_payers():
    payers = {}
    for spec in PAYER_SPECS:
        p, _ = Payer.objects.get_or_create(
            code=spec["code"],
            defaults=dict(
                name=spec["name"], country="AE", default_sla_minutes=spec["sla"],
                contact_email=f"providers@{spec['code'].lower()}.ae",
                approval_rate=spec["appr"], denial_rate=spec["den"], is_active=True,
            ),
        )
        payers[spec["code"]] = p
    return payers


def _get_or_create_agents():
    agents = {}
    for atype, name in AGENT_SPECS:
        a, _ = Agent.objects.get_or_create(
            agent_type=atype,
            defaults=dict(name=name, version="1.2.0", region="me-central-1", is_active=True),
        )
        agents[atype] = a
    return agents


def _get_or_create_rules(payers):
    """Create the Dubai DHA/DHPO/NABIDH + payer-stacked + learned rule set."""
    rules = {}
    for spec in RULE_SPECS:
        code = spec["code"]
        rule, _ = Rule.objects.get_or_create(
            rule_code=spec["rule_code"],
            effective_to__isnull=True,
            defaults=dict(
                name=spec["name"],
                rule_type=spec["rule_type"],
                workflow_step=spec["workflow_step"],
                payer=payers[spec["payer_code"]] if spec["payer_code"] else None,
                code_system=Rule.CodeSystem.CPT if code else "",
                code=code,
                condition_json=spec["condition_json"],
                action=spec["action"],
                severity=spec["severity"],
                source=spec["source"],
                status=spec.get("status", Rule.Status.ACTIVE),
                is_active=spec.get("status", Rule.Status.ACTIVE) == Rule.Status.ACTIVE,
                scenario_key=spec.get("scenario_key", ""),
                support_count=spec.get("support_count", 0),
            ),
        )
        rules[spec["rule_code"]] = rule
    return rules


def _get_or_create_policies(payers):
    policies = []
    for cpt, meta in CPT_CATALOG.items():
        policy, _ = PriorAuthPolicy.objects.get_or_create(
            payer=None, cpt_code=cpt,
            defaults=dict(pre_auth_required=meta["policy"], is_active=True),
        )
        policies.append(policy)
    return policies


# --------------------------------------------------------------------------
# Patients (additive)
# --------------------------------------------------------------------------

def _seed_patients(orgs, facilities, payers, n=25, run_tag=""):
    payer_codes = [p["code"] for p in PAYER_SPECS]
    patients = []
    for i in range(n):
        is_female = i % 2 == 0
        first = RNG.choice(FIRST_NAMES_F if is_female else FIRST_NAMES_M)
        last = RNG.choice(LAST_NAMES)
        org_key = "ALNOOR" if i % 5 < 3 else "EFC"
        org = orgs[org_key]
        facility = facilities[org_key][i % len(facilities[org_key])]
        payer_code = payer_codes[i % len(payer_codes)]
        mrn = f"MRN-{run_tag}-{i:03d}"
        dob = date(1965 + (i * 3) % 45, 1 + i % 12, 1 + i % 27)
        patient = Patient.objects.create(
            organization=org, facility=facility, mrn=mrn,
            first_name=first, last_name=last, date_of_birth=dob,
            gender="F" if is_female else "M",
            emirates_id=f"784-{dob.year}-{1000000 + i * 37}-{i % 10}",
            phone=f"+9715{RNG.randint(10000000, 99999999)}",
            email=f"{first.lower().replace(' ', '')}.{last.split()[-1].lower()}{i}@patient.demo",
            nationality=RNG.choice(NATIONALITIES),
            preferred_language="en", is_active=True,
        )
        # 3 of 25 patients get a lapsed coverage to exercise eligibility failure.
        cov_status = Coverage.Status.ACTIVE
        if i in (4, 11, 19):
            cov_status = Coverage.Status.EXPIRED if i != 19 else Coverage.Status.SUSPENDED
        coverage = Coverage.objects.create(
            patient=patient, payer=payers[payer_code],
            member_id=f"{payer_code[:3]}-{100000 + i}",
            policy_number=f"POL-{payer_code}-{mrn[-4:]}",
            plan_name=f"{payers[payer_code].name} Gold Network", network="Gold",
            effective_from=date(2025, 1, 1), effective_to=date(2026, 12, 31),
            status=cov_status,
        )
        patients.append(dict(patient=patient, coverage=coverage, org=org, facility=facility, payer_code=payer_code))
    return patients


# --------------------------------------------------------------------------
# Claim scenarios (additive) -- built by walking claims through the real
# pipeline services so rule citations / statuses match production behavior.
# --------------------------------------------------------------------------

# Documents whose title needs to be attached for a given (cpt, payer) combo's
# applicable PREAUTH rules to PASS instead of FAIL/FLAG.
def _required_doc_titles(cpt: str, payer_code: str | None) -> list[str]:
    titles: list[str] = []
    for spec in RULE_SPECS:
        if spec["workflow_step"] != Rule.WorkflowStep.PREAUTH or spec["code"] != cpt:
            continue
        if spec["payer_code"] and spec["payer_code"] != payer_code:
            continue
        docs = spec["condition_json"].get("required_documents")
        if docs:
            titles.extend(docs)
    return titles


def _wire_citations(run, decision=None) -> list[int]:
    """
    Backfill RuleCitation bibliography (title/reference/url/excerpt) for this
    run and mirror the cited rules onto AgentDecision.cited_rules -- keeps the
    older linkage points connected to the live RuleCitation data instead of
    sitting empty (per the citation-wiring requirement).
    """
    citations = list(RuleCitation.objects.filter(agent_run=run).select_related("rule"))
    for citation in citations:
        for field, value in _bibliography(citation.rule).items():
            setattr(citation, field, value)
    if citations:
        RuleCitation.objects.bulk_update(citations, ["title", "reference", "url", "excerpt"])
    rule_ids = [c.rule_id for c in citations]
    decision = decision if decision is not None else getattr(run, "decision", None)
    if rule_ids and decision is not None:
        decision.cited_rules.set(rule_ids)
    return rule_ids


def _make_encounter_and_claim(entry, cpt, seq, *, clinician, service_days_ago, run_tag, clinical_note=True):
    now = timezone.now()
    patient, coverage, org, facility = entry["patient"], entry["coverage"], entry["org"], entry["facility"]
    meta = CPT_CATALOG[cpt]
    service_date = now - timedelta(days=service_days_ago)

    encounter = Encounter.objects.create(
        organization=org, facility=facility, patient=patient, clinician=clinician,
        care_setting=Encounter.CareSetting.OUTPATIENT,
        encounter_date=service_date, started_at=service_date, ended_at=service_date,
        status=Encounter.Status.CLAIM_GENERATED,
        transcript=f"Physician reviews {meta['desc'].lower()} for {patient.full_name}.",
        soap_note=f"{meta['icd_desc']}; procedure {cpt} ({meta['desc']}).",
        chief_complaint=meta["icd_desc"],
    )
    if clinical_note:
        Document.objects.create(
            organization=org, claim=None, encounter=encounter,
            kind=Document.DocKind.CLINICAL_NOTE, title="Clinical Note",
            file=f"documents/demo/clinical-note-{seq}.txt",
        )
    pc_icd = ProposedCode.objects.create(
        encounter=encounter, code_system=ProposedCode.CodeSystem.ICD10, code=meta["icd"],
        description=meta["icd_desc"], confidence=0.9, proposed_by="system",
        status=ProposedCode.Status.CONFIRMED,
    )
    pc_cpt = ProposedCode.objects.create(
        encounter=encounter, code_system=ProposedCode.CodeSystem.CPT, code=cpt,
        description=meta["desc"], confidence=0.87, proposed_by="system",
        status=ProposedCode.Status.CONFIRMED,
    )
    AttestedCode.objects.create(
        encounter=encounter, proposed_code=pc_icd, clinician=clinician,
        code_system=ProposedCode.CodeSystem.ICD10, code=meta["icd"],
        description=meta["icd_desc"], status=AttestedCode.Status.ACCEPTED,
    )
    at_cpt = AttestedCode.objects.create(
        encounter=encounter, proposed_code=pc_cpt, clinician=clinician,
        code_system=ProposedCode.CodeSystem.CPT, code=cpt,
        description=meta["desc"], status=AttestedCode.Status.ACCEPTED,
    )

    claim = Claim.objects.create(
        organization=org, facility=facility, patient=patient, payer=coverage.payer,
        coverage=coverage, encounter=encounter,
        claim_number=f"CLM-DEMO-{run_tag}-{seq:04d}",
        claim_type=Claim.ClaimType.OUTPATIENT,
        service_date=service_date.date(),
        procedure_summary=f"{meta['desc']} ({cpt})",
        total_amount=Decimal(meta["price"]),
        currency="AED",
        created_by=clinician,
    )
    ClaimLine.objects.create(
        claim=claim, line_number=1, cpt_code=cpt, icd10_code=meta["icd"],
        icd_codes=[meta["icd"]], description=meta["desc"],
        units=Decimal("1.00"), unit_price=Decimal(meta["price"]),
        billed_amount=Decimal(meta["price"]), attested_code=at_cpt,
    )
    return claim, encounter


def _run_preauth_agent(claim, *, actor, doc_pass: bool):
    """Non-HTTP mirror of PreAuthRequestViewSet.run_check/_finish_run (ALP preauth)."""
    payer_code = claim.payer.code if claim.payer_id else None
    if doc_pass:
        for title in _required_doc_titles(claim.lines.first().cpt_code, payer_code):
            Document.objects.get_or_create(
                organization=claim.organization, claim=claim, title=title,
                defaults=dict(kind=Document.DocKind.PREAUTH_SUPPORT, file=f"documents/demo/{claim.claim_number}-{title[:20]}.txt"),
            )

    agent, _ = Agent.objects.get_or_create(
        agent_type=Agent.AgentType.PREAUTH,
        defaults={"name": "Pre-Authorization Agent", "version": "1.0.0"},
    )
    run = AgentRun.objects.create(
        claim=claim, agent=agent, mode=AgentRun.Mode.ASSIST, status=AgentRun.Status.RUNNING,
        started_at=timezone.now(),
    )
    cpt_codes = sorted({ln.cpt_code for ln in claim.lines.all() if ln.cpt_code})
    policy = lookup_prior_auth_requirement(claim)

    if policy == PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED:
        decision, aggregate, needs_review = AgentDecision.Decision.PREAUTH_NOT_REQUIRED, PreAuthRequest.AggregateAction.APPROVE, False
        result, confidence, explanation = PreAuthRequest.Result.NOT_REQUIRED, 0.9, "PriorAuthPolicy: pre-auth not required for claim CPT(s)."
        required_docs, flags, likelihood, score_factors, evaluation = [], [], None, [], None
    elif policy == PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE:
        decision, aggregate, needs_review = AgentDecision.Decision.NEEDS_REVIEW, PreAuthRequest.AggregateAction.FLAG, True
        result, confidence, explanation = PreAuthRequest.Result.NEEDS_REVIEW, 0.5, "PriorAuthPolicy: enable_to_determine - human review required."
        required_docs, flags, likelihood, score_factors, evaluation = [], ["policy_enable_to_determine"], None, [], None
    else:
        rules = list(rules_for_step(Rule.WorkflowStep.PREAUTH, payer=claim.payer))
        evaluation = evaluate_rules(claim, rules)
        failed = evaluation.failed
        if evaluation.has_block_failure or failed:
            confidence = 0.88
            required_docs = list(evaluation.missing_documents)
            explanation = f"Pre-auth rule evaluation failed (risk={evaluation.total_risk_score})."
            flags = ["preauth_rule_fail", f"risk:{evaluation.total_risk_score}"]
        else:
            confidence, required_docs, flags = 0.8, [], []
            explanation = f"No pre-auth rule failures (risk={evaluation.total_risk_score}); evaluated {len(evaluation.evaluated)} rule(s)."
        aggregate = derive_aggregate_action(evaluation, policy=policy)
        needs_review = aggregate != PreAuthRequest.AggregateAction.APPROVE
        result = PreAuthRequest.Result.NEEDS_REVIEW if needs_review else PreAuthRequest.Result.NOT_REQUIRED
        decision = AgentDecision.Decision.NEEDS_REVIEW if needs_review else AgentDecision.Decision.PREAUTH_NOT_REQUIRED
        likelihood_info = compute_approval_likelihood(claim, evaluation, cpt_codes=cpt_codes)
        likelihood, score_factors = likelihood_info.score, list(likelihood_info.top_factors)
        persist_rule_citations(run, evaluation)

    agent_decision = AgentDecision.objects.create(
        agent_run=run, decision=decision, confidence_score=confidence, reasoning_text=explanation,
        recommended_action=aggregate, approval_likelihood=likelihood, risk_flags=flags, missing_info=required_docs,
    )
    run.status, run.completed_at = AgentRun.Status.COMPLETED, timezone.now()
    run.save(update_fields=["status", "completed_at"])

    cited_ids = _wire_citations(run, agent_decision)

    preauth = PreAuthRequest.objects.create(
        claim=claim, agent_run=run, result=result, policy_pre_auth_required=policy,
        aggregate_action=aggregate, confidence_score=confidence, approval_likelihood=likelihood,
        score_factors=score_factors, required_documents=required_docs, risk_flags=flags,
        cited_rule_ids=cited_ids, explanation=explanation,
    )

    next_status = Claim.Status.PENDING_HUMAN_REVIEW if needs_review else Claim.Status.PREAUTH_DONE
    claim_status_service.transition(
        claim, to_status=next_status, actor=actor,
        reason="Pre-auth agent needs human review" if needs_review else "Pre-auth agent completed",
        source="agent",
    )
    claim.refresh_from_db()
    if needs_review:
        apply_review_sla(claim)
        upsert_preauth_inbox_item(claim, aggregate_action=aggregate)
    elif policy == PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED:
        handoff_to_submission(claim, actor=actor, reason="PriorAuthPolicy not_required; skip to claim submission")
        claim.refresh_from_db()
    return preauth, agent_decision


def _human_review(claim, *, reviewer, decision, to_status, correction_category="", comments=""):
    latest_run = claim.agent_runs.order_by("-id").first()
    agent_decision = getattr(latest_run, "decision", None) if latest_run else None
    review = HumanReview.objects.create(
        claim=claim, agent_decision=agent_decision, reviewer=reviewer, decision=decision,
        correction_category=correction_category, comments=comments,
        time_spent_seconds=RNG.randint(90, 600),
    )
    claim_status_service.transition(
        claim, to_status=to_status, actor=reviewer, reason=f"Human review: {decision}", source="human",
    )
    claim.refresh_from_db()
    close_open_inbox_items(claim)
    return review, agent_decision


def _add_divergence(claim, agent_decision, review, *, scenario_key, resolution, learned_rule, resolved_by):
    return Divergence.objects.create(
        claim=claim, agent_decision=agent_decision, human_review=review,
        workflow_step="preauth", service_summary=claim.procedure_summary,
        scenario_key=scenario_key, resolution=resolution, status=Divergence.Status.LEARNED_RULE_CREATED,
        learned_rule=learned_rule, resolved_by=resolved_by, resolved_at=timezone.now(),
        notes=f"Divergence review that fed learned rule {learned_rule.rule_code}.",
    )


# 30 scenarios: (patient_idx, cpt, target_path, service_days_ago, extra flags).
# Patient index determines payer (index % 5 -> DAMAN/ENAYA/SUKOON/NEXTCARE/NEURON,
# see _seed_patients) so payer-specific rules below actually get evaluated
# against a claim from the payer they target.
SCENARIOS = [
    (0, "99213", "intake", 0, {}),                                        # DAMAN
    (1, "99214", "intake", 0, {}),                                        # ENAYA
    (2, "20610", "eligibility_pending", 1, {}),                           # SUKOON
    (4, "62311", "eligibility_failed", 3, {}),                            # NEURON, expired coverage
    (11, "97110", "eligibility_failed", 2, {}),                           # ENAYA, expired coverage
    (3, "99213", "ready_for_preauth", 4, {}),                             # NEXTCARE
    (5, "99214", "ready_for_preauth", 5, {"clinical_note": False}),       # DAMAN, MDX-GLB-002 flags missing note
    (6, "70551", "preauth_pending", 2, {"doc_pass": True}),               # ENAYA, REG-DHA-001 passes
    (7, "27447", "preauth_done", 6, {"doc_pass": True}),                  # SUKOON, REG-DHPO-002+SUK-ADD-005 pass
    (8, "43644", "preauth_done", 7, {}),                                  # NEXTCARE, no payer rule applies, still cleared
    (9, "70551", "human_review", 3, {"doc_pass": False}),                 # NEURON, REG-DHA-001 fails
    (10, "43644", "human_review", 4, {"doc_pass": False}),                # DAMAN, DAM-UNQ-001 BLOCKs
    (12, "27447", "human_review", 5, {"doc_pass": False}),                # SUKOON, REG-DHPO-002+SUK-ADD-005 BLOCK
    (13, "62311", "human_review", 2, {}),                                 # NEXTCARE, enable_to_determine
    (14, "90837", "under_review", 6, {"doc_pass": False}),                # NEURON, NEU-UNQ-002 fails
    (18, "59400", "under_review", 8, {"doc_pass": False}),                # NEXTCARE, NEX-UNQ-003 fails
    (15, "43644", "approved_override", 9, {"doc_pass": False}),           # DAMAN, DAM-UNQ-001 fails -> reviewer overrides
    (16, "70551", "escalated", 10, {"doc_pass": False}),                  # ENAYA, REG-DHA-001 fails -> escalate
    (20, "99213", "submitted", 12, {}),                                   # DAMAN, not_required -> auto handoff -> submit
    (21, "99214", "submitted", 14, {}),                                   # ENAYA
    (22, "20610", "submitted", 11, {}),                                   # SUKOON
    (17, "27447", "submitted", 20, {"doc_pass": True}),                   # SUKOON, cleared -> handoff -> submit
    (23, "70551", "submitted", 18, {"doc_pass": True}),                   # NEXTCARE, REG-DHA-001 passes -> submit
    (0, "97110", "submission_failed", 15, {}),                            # DAMAN, submitted then simulated timeout
    (1, "99213", "adjudicated", 25, {}),                                  # ENAYA
    (2, "99214", "reconciled", 30, {}),                                   # SUKOON
    (3, "20610", "underpaid", 28, {}),                                    # NEXTCARE
    (24, "27447", "appeal_submitted", 35, {"doc_pass": True}),            # NEURON, cleared -> underpaid -> appeal
    (6, "90837", "divergence_daman", 5, {"doc_pass": False}),             # forced to a DAMAN patient below
    (7, "43644", "divergence_sukoon", 9, {"doc_pass": False}),            # forced to a SUKOON patient below
]


def _seed_claims(patients, agents, users, rules, run_tag, *, stdout):
    clinicians = users["clinician"]
    reviewers = users["reviewer"]
    status_counts: dict[str, int] = {}
    for seq, (pidx, cpt, path, days_ago, flags) in enumerate(SCENARIOS, start=1):
        entry = patients[pidx % len(patients)]
        # Route divergence scenarios to the payer the learned rule needs.
        if path == "divergence_daman":
            entry = next(p for p in patients if p["payer_code"] == "DAMAN")
        elif path == "divergence_sukoon":
            entry = next(p for p in patients if p["payer_code"] == "SUKOON")
        clinician = clinicians[seq % len(clinicians)]
        reviewer = reviewers[seq % len(reviewers)]
        claim, encounter = _make_encounter_and_claim(
            entry, cpt, seq, clinician=clinician, service_days_ago=days_ago, run_tag=run_tag,
            clinical_note=flags.get("clinical_note", True),
        )

        if path == "intake":
            pass  # stays at READY_FOR_ELIGIBILITY (model default)
        elif path == "eligibility_pending":
            claim_status_service.transition(claim, to_status=Claim.Status.ELIGIBILITY_PENDING, reason="Eligibility agent started", source="agent")
            upsert_inbox_item(claim, item_type=InboxItem.ItemType.CLAIM, tab_key="my_work", title=f"{entry['patient'].full_name} - {claim.claim_number}", subtitle="Eligibility in progress", priority=InboxItem.Priority.NORMAL)
        else:
            check = kickoff_eligibility_agent(claim, actor=clinician)
            claim.refresh_from_db()
            if check.agent_run_id:
                rule_ids = _wire_citations(check.agent_run)
                if rule_ids:
                    check.cited_rule_ids = rule_ids
                    check.save(update_fields=["cited_rule_ids", "updated_at"])

            if path == "eligibility_failed":
                upsert_inbox_item(claim, item_type=InboxItem.ItemType.CLAIM, tab_key="my_work", title=f"{entry['patient'].full_name} - {claim.claim_number}", subtitle="Eligibility failed - lapsed coverage", priority=InboxItem.Priority.HIGH)
            elif claim.status == Claim.Status.READY_FOR_PREAUTH:
                if path == "ready_for_preauth":
                    upsert_inbox_item(claim, item_type=InboxItem.ItemType.CLAIM, tab_key="my_work", title=f"{entry['patient'].full_name} - {claim.claim_number}", subtitle="Ready for pre-auth", priority=InboxItem.Priority.NORMAL)
                else:
                    _run_preauth_agent(claim, actor=clinician, doc_pass=flags.get("doc_pass", True))
                    claim.refresh_from_db()

                    if path == "preauth_pending":
                        submit_prior_auth(claim)
                    elif path in ("human_review", "under_review", "approved_override", "escalated", "divergence_daman", "divergence_sukoon"):
                        if claim.status == Claim.Status.PENDING_HUMAN_REVIEW:
                            if path == "human_review":
                                pass  # leave open in the review queue
                            elif path == "under_review":
                                claim_status_service.transition(claim, to_status=Claim.Status.UNDER_REVIEW, actor=reviewer, reason="Reviewer picked up claim", source="human")
                            elif path == "escalated":
                                claim_status_service.transition(claim, to_status=Claim.Status.ESCALATED, actor=reviewer, reason="Escalated: needs senior sign-off", source="human")
                            elif path == "approved_override":
                                _human_review(claim, reviewer=reviewer, decision=HumanReview.Decision.OVERRIDE, to_status=Claim.Status.APPROVED, correction_category=HumanReview.CorrectionCategory.PAYER_POLICY, comments="Reviewer overrode agent FLAG after confirming documentation with provider.")
                            elif path in ("divergence_daman", "divergence_sukoon"):
                                review, agent_decision = _human_review(claim, reviewer=reviewer, decision=HumanReview.Decision.OVERRIDE, to_status=Claim.Status.APPROVED, correction_category=HumanReview.CorrectionCategory.WRONG_RULE, comments="Reviewer identified a payer-specific pattern the agent missed.")
                                learned_code = "LRN-001" if path == "divergence_daman" else "LRN-003"
                                divergence = _add_divergence(claim, agent_decision, review, scenario_key=rules[learned_code].scenario_key, resolution=Divergence.Resolution.HUMAN_CORRECT, learned_rule=rules[learned_code], resolved_by=reviewer)
                                rules[learned_code].source_divergence = divergence
                                rules[learned_code].save(update_fields=["source_divergence", "updated_at"])
                    elif path in ("preauth_done", "submitted", "submission_failed", "adjudicated", "reconciled", "underpaid", "appeal_submitted"):
                        # NOT_REQUIRED-policy claims are auto-handed-off to APPROVED
                        # by _run_preauth_agent already; REQUIRED/CONDITIONAL ones
                        # are still sitting at PREAUTH_DONE. handoff_to_submission()
                        # is a no-op (returns the existing submission) if already APPROVED.
                        if path != "preauth_done" and claim.status in (Claim.Status.PREAUTH_DONE, Claim.Status.APPROVED):
                            submission = handoff_to_submission(claim, actor=clinician)
                            claim.refresh_from_db()
                            submit_claim_to_dhpo(submission, actor=clinician)
                            claim.refresh_from_db()
                            if path == "submission_failed":
                                claim_status_service.transition(claim, to_status=Claim.Status.SUBMISSION_FAILED, actor=clinician, reason="Simulated DHPO portal timeout", source="agent")
                            elif path in ("adjudicated", "reconciled", "underpaid", "appeal_submitted"):
                                claim_status_service.transition(claim, to_status=Claim.Status.ADJUDICATED, actor=clinician, reason="Payer remittance received", source="agent")
                                claim.refresh_from_db()
                                if path == "reconciled":
                                    claim_status_service.transition(claim, to_status=Claim.Status.RECONCILED, actor=clinician, reason="Paid in full", source="agent")
                                elif path in ("underpaid", "appeal_submitted"):
                                    claim_status_service.transition(claim, to_status=Claim.Status.UNDERPAID, actor=clinician, reason="Partial payment received", source="agent")
                                    if path == "appeal_submitted":
                                        claim.refresh_from_db()
                                        claim_status_service.transition(claim, to_status=Claim.Status.APPEAL_SUBMITTED, actor=clinician, reason="Appeal filed for underpayment", source="human")
        claim.refresh_from_db()
        status_counts[claim.status] = status_counts.get(claim.status, 0) + 1
        stdout.write(f"  claim {claim.claim_number:16} status={claim.status:22} cpt={cpt} path={path}")
    return status_counts


def seed_all(*, stdout, style):
    run_tag = timezone.now().strftime("%m%d%H%M%S")
    orgs = _get_or_create_orgs()
    facilities = _get_or_create_facilities(orgs)
    users = _get_or_create_users(orgs, facilities)
    payers = _get_or_create_payers()
    agents = _get_or_create_agents()
    rules = _get_or_create_rules(payers)
    policies = _get_or_create_policies(payers)
    patients = _seed_patients(orgs, facilities, payers, n=25, run_tag=run_tag)

    stdout.write(style.SUCCESS(f"Reference data ready: {len(orgs)} orgs, {sum(len(f) for f in facilities.values())} facilities, "
                                f"{sum(len(v) for v in users.values())} users, {len(payers)} payers, {len(agents)} agents, "
                                f"{len(rules)} rules, {len(policies)} policies."))
    stdout.write(f"New batch: {len(patients)} patients (run_tag={run_tag}), seeding claims...")
    status_counts = _seed_claims(patients, agents, users, rules, run_tag, stdout=stdout)

    claim_total = sum(status_counts.values())
    assert claim_total == len(SCENARIOS), f"Expected {len(SCENARIOS)} claims, created {claim_total}"
    assert Rule.objects.filter(rule_code__in=[s["rule_code"] for s in RULE_SPECS]).count() == len(RULE_SPECS), (
        "Not all 15 seeded rules are present."
    )
    cited_this_run = RuleCitation.objects.filter(
        agent_run__claim__claim_number__startswith="CLM-DEMO-"
    ).exclude(title="")
    assert cited_this_run.exists(), "Expected at least one RuleCitation with bibliography wired."

    return {
        "organizations": Organization.objects.count(),
        "facilities": Facility.objects.count(),
        "users": UserModel.objects.count(),
        "payers": Payer.objects.count(),
        "rules": Rule.objects.count(),
        "prior_auth_policies": PriorAuthPolicy.objects.count(),
        "patients_this_run": len(patients),
        "claims_this_run": claim_total,
        "claim_status_breakdown": status_counts,
        "rule_citations": RuleCitation.objects.count(),
        "preauth_requests": PreAuthRequest.objects.count(),
        "eligibility_checks": EligibilityCheck.objects.count(),
        "human_reviews": HumanReview.objects.count(),
        "divergences": Divergence.objects.count(),
        "inbox_items_open": InboxItem.objects.filter(status=InboxItem.Status.OPEN).count(),
        "audit_events": AuditEvent.objects.count(),
    }
