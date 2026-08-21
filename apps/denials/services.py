"""Denial recovery against LLD §3.3.9 denial_case / appeal (no DenialHandoff)."""
from __future__ import annotations

from datetime import timedelta
from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from apps.common.enums import AppealAuthor, AppealStatus, DenialCategory, PaymentStatus
from apps.denials.models import Appeal, Denial, DenialCase
from apps.reconciliation.models import Variance
import hashlib
import json

def _patient_name(case) -> str:
    if case is None or not case.patient_id:
        return ""
    p = case.patient
    try:
        return p.get_full_name() or ""
    except Exception:
        return getattr(p, "mrn", "") or ""


def _category_for_code(code: str) -> str:
    u = (code or "").upper()
    if u.startswith("AUTH"):
        return DenialCategory.AUTHORIZATION
    if u.startswith("MNEC"):
        return DenialCategory.MEDICAL_NECESSITY
    if u.startswith("PRCE") or u.startswith("BENX"):
        return DenialCategory.BENEFIT_LIMIT
    return DenialCategory.CODING


@transaction.atomic
def create_denial_from_variance(
    variance: Variance,
    *,
    actor=None,
) -> DenialCase:
    """Materialize DenialCase + draft Appeal from a recon variance (replaces handoff)."""
    recon = variance.reconciliation
    if recon is None:
        raise ValueError("Variance has no reconciliation")

    existing = None
    if variance.appeal_id:
        existing = DenialCase.objects.filter(appeals__id=variance.appeal_id).first()
    if existing is not None:
        return existing

    denial_code = variance.denial_code_id or "PRCE-002"
    denial = DenialCase.objects.create(
        tenant=variance.tenant,
        case=recon.case,
        claim_id=recon.claim_id,
        payer=recon.payer,
        denial_code_id=denial_code,
        category=_category_for_code(denial_code),
        amount_aed=variance.amount_aed,
        deadline_at=timezone.now() + timedelta(days=14),
        winnability=Decimal("55.00"),
        status=AppealStatus.PENDING,
    )
    appeal = Appeal.objects.create(
        tenant=variance.tenant,
        denial_case=denial,
        status=AppealStatus.DRAFT,
        drafted_by=AppealAuthor.AGENT,
        evidence=[],
        urgency_score=Decimal("70.00"),
        value_score=Decimal("50.00"),
        winnability_score=Decimal("55.00"),
        priority_score=Decimal("60.00"),
    )
    variance.routed_to_appeal = True
    variance.appeal_id = appeal.id
    variance.save(update_fields=["routed_to_appeal", "appeal_id", "updated_at"])
    return denial


# Back-compat name used by older callers.
def create_denial_from_handoff(*args, **kwargs):
    raise RuntimeError(
        "DenialHandoff removed — use create_denial_from_variance(Variance) or flag_variance()"
    )


def format_appeal_display_id(denial_or_id, claim_id: str | None = None) -> str:
    """Format a clean display ID for an appeal (e.g. APL-1003, APL-1014) instead of a raw UUID."""
    import re
    c_id = ""
    d_id = ""
    if hasattr(denial_or_id, "claim_id"):
        c_id = str(denial_or_id.claim_id or "")
        d_id = str(denial_or_id.id or "")
    else:
        d_id = str(denial_or_id or "")
        c_id = str(claim_id or "")

    # 1. If claim_id contains numbers (e.g. CLM-1003, HF-UNDER-08, DEMO-03, 1003):
    m = re.findall(r"\d+", c_id)
    if m:
        num_str = m[-1]
        num = int(num_str)
        if num < 1000:
            num = 1000 + num
        return f"APL-{num}"

    # 2. Deterministic 4-digit ID from UUID:
    clean_hex = d_id.replace("-", "")
    if clean_hex:
        try:
            num = 1000 + (int(clean_hex[:6], 16) % 9000)
            return f"APL-{num}"
        except Exception:
            pass
    return "APL-1001"


def denial_fe_payload(denial: DenialCase) -> dict:
    appeal = denial.appeals.order_by("created_at").first()
    patient = _patient_name(denial.case)
    display_id = format_appeal_display_id(denial)
    return {
        "id": display_id,
        "denial_id": str(denial.id),
        "denial_number": display_id,
        "appeal_id": str(appeal.id) if appeal else str(denial.id),
        "claimId": denial.claim_id,
        "patientName": patient or "—",
        "payer": denial.payer.name if denial.payer_id else "—",
        "amountAed": float(denial.amount_aed),
        "denialCode": str(getattr(denial, "denial_code_id", None) or getattr(denial, "denial_code", None) or "—"),
        "denialReason": getattr(denial, "root_cause", getattr(denial, "category", "—")),
        "status": denial.status,
        "filedAt": denial.created_at.isoformat() if denial.created_at else timezone.now().isoformat(),
    }


@transaction.atomic
def resolve_denial(denial: DenialCase, *, outcome: str, actor=None) -> dict:
    """Mark denial/appeal Won|Lost and close linked variance."""
    if outcome not in ("won", "lost"):
        raise ValueError(f"Invalid outcome={outcome!r}")
    if denial.status in {AppealStatus.WON, AppealStatus.LOST}:
        raise ValueError(f"Denial already terminal status={denial.status}")

    appeal = denial.appeals.order_by("created_at").first()
    if appeal is None:
        appeal = Appeal.objects.create(
            tenant=denial.tenant,
            denial_case=denial,
            status=AppealStatus.DRAFT,
            drafted_by=AppealAuthor.HUMAN,
            evidence=[],
        )

    if outcome == "won":
        denial.status = AppealStatus.WON
        appeal.status = AppealStatus.WON
        appeal.recovered_aed = denial.amount_aed
    else:
        denial.status = AppealStatus.LOST
        appeal.status = AppealStatus.LOST
    appeal.outcome_at = timezone.now()
    appeal.submitted_at = appeal.submitted_at or timezone.now()
    appeal.save()
    denial.save(update_fields=["status", "updated_at"])

    variance = Variance.objects.filter(appeal_id=appeal.id).select_related(
        "reconciliation__case"
    ).first()
    recon = None
    remittance = None
    if variance is not None:
        from apps.reconciliation.services import resolve_variance

        recon_row = variance.reconciliation
        remittance = recon_row.case.claim_submissions.first() if False else None
        # Resolve via remittance linked through claim_submission on recon case.
        from apps.reconciliation.models import Remittance

        remittance = (
            Remittance.objects.filter(
                tenant_id=denial.tenant_id,
                claim_submission__claim_id=denial.claim_id,
            )
            .order_by("-received_at")
            .first()
        )
        if remittance is not None:
            recon = resolve_variance(
                remittance,
                outcome="recovered" if outcome == "won" else "written_off",
                reviewer=actor,
                resolved_amount=denial.amount_aed if outcome == "won" else None,
            )
        else:
            if denial.case_id:
                denial.case.payment_status = (
                    PaymentStatus.PAID if outcome == "won" else PaymentStatus.RECONCILED
                )
                denial.case.save(update_fields=["payment_status", "updated_at"])

    return {
        "denial_id": str(denial.id),
        "denial_status": denial.status,
        "appeal_status": appeal.status,
        "claim_status": denial.case.status if denial.case_id else None,
        "remittance_status": None,
        "remittance_id": str(remittance.id) if remittance else None,
        "variance_case_status": recon.status if recon else None,
        "fe_case": denial_fe_payload(denial),
    }


class DenialAppealAgent:
    """
    Group J - Denial Appeal & Recovery Agent
    Orchestrates the workflow of appealing a denied claim or shortfall.
    """

    def __init__(self, denial_case: DenialCase):
        self.denial = denial_case
        self.appeal = denial_case.appeals.order_by("created_at").first()
        if not self.appeal:
            self.appeal = Appeal.objects.create(
                tenant=self.denial.tenant,
                denial_case=self.denial,
                status=AppealStatus.DRAFT,
                drafted_by=AppealAuthor.AGENT,
                evidence=[],
            )

    def categorize_denial(self):
        """
        WP-87: Denial Categorization & Root-Cause Mapping
        Map denial code to a root cause category (AUTH, CODE, etc.).
        """
        code = self.denial.denial_code_id or ""
        category = _category_for_code(code)
        self.denial.root_cause = category
        self.denial.save(update_fields=['root_cause', 'updated_at'])

    def assemble_evidence(self):
        """
        WP-88: Evidence Assembly & Citation
        Gather clinical, coverage, and regulatory evidence.
        """
        # Stubbed for Phase 2: Create mock EvidenceItems
        from apps.denials.models import EvidenceItem
        
        # In a real scenario, this would query Encounter, Policy, and Rule APIs
        if not self.denial.evidence_items.exists():
            EvidenceItem.objects.create(
                tenant=self.denial.tenant,
                denial_case=self.denial,
                evidence_type='CLINICAL',
                source_type='ENCOUNTER',
                citation='Patient encounter note 2026-08',
                relevance_score=Decimal('90.00'),
                extracted_at=timezone.now()
            )
            EvidenceItem.objects.create(
                tenant=self.denial.tenant,
                denial_case=self.denial,
                evidence_type='REGULATORY',
                source_type='RULE',
                citation='DHA Rule ECL-AUTH-042',
                relevance_score=Decimal('85.00'),
                extracted_at=timezone.now()
            )
        
        # update appeal evidence array for backward compatibility
        self.appeal.evidence = [{"type": "CLINICAL"}, {"type": "REGULATORY"}]
        self.appeal.save(update_fields=['evidence', 'updated_at'])

    def draft_appeal(self):
        """
        WP-89: Appeal Letter Drafting
        Invoke Claude to draft a payer-specific appeal letter based on evidence.
        (Mocked since AWS is unavailable, but implements PHI boundary).
        """
        from apps.common.deidentification import tokenize_text
        import json

        # 1. Gather patient identifiers for PHI redaction
        identifiers = []
        if self.denial.case and self.denial.case.patient:
            patient = self.denial.case.patient
            if getattr(patient, 'first_name', None):
                identifiers.append(('PATIENTNAME', patient.get_full_name()))
            if getattr(patient, 'mrn', None):
                identifiers.append(('MEMBERID', patient.mrn))
            if getattr(patient, 'phone', None):
                identifiers.append(('PHONENUMBER', patient.phone))
            # In a real app, gather emirates_id, dob, email, etc.

        # 2. Gather Evidence Context
        evidence_texts = []
        for item in self.denial.evidence_items.all():
            evidence_texts.append(f"[{item.evidence_type} from {item.source_type}]: {item.citation}")
        
        raw_context = f"Patient: {_patient_name(self.denial.case)}\nDenial Code: {self.denial.denial_code_id}\nEvidence: {'; '.join(evidence_texts)}"

        # 3. Apply PHI Boundary (tokenize_text)
        deidentified = tokenize_text(raw_context, identifiers)

        # 4. Mock Bedrock/Claude output
        # Here we pretend we sent `deidentified.text` to the BedrockModelGateway
        mock_llm_output = f"""
To Whom It May Concern at {self.denial.payer.name if self.denial.payer else "the Insurance Provider"},

We are writing to formally appeal the denial of claim {self.denial.claim_id} for {deidentified.token_map.get('[PATIENTNAME_1]', '[PATIENTNAME_1]')}.
The claim was denied for reason code {self.denial.denial_code_id}.

Based on our records, we are submitting the following evidence to support this appeal:
{deidentified.text}

Please process this appeal within the regulatory deadline.

Sincerely,
Medexa Revenue Recovery Team
"""

        # 5. Untokenize (re-hydrate PHI)
        final_letter = mock_llm_output
        for token, raw_value in deidentified.token_map.items():
            final_letter = final_letter.replace(token, raw_value)

        # 6. Save the draft
        self.appeal.appeal_draft = final_letter.strip()
        self.appeal.save(update_fields=['appeal_draft', 'updated_at'])

    def score_and_triage(self):
        """
        WP-90: Urgency/Winnability Scoring & Prioritization
        Score the appeal to prioritize the human reviewer's work queue.
        """
        # Logic from spec:
        # urgency_score = 100 * (1 - (days_remaining / regulatory_window))
        # winnability_score = (evidence_count / max_evidence) * quality_multiplier
        
        regulatory_window = 30
        deadline = self.denial.deadline_at or (timezone.now() + timedelta(days=30))
        days_remaining = max(0, (deadline - timezone.now()).days)
        
        urgency = 100 * (1 - (days_remaining / regulatory_window))
        urgency = min(100, max(0, urgency))
        
        evidence_count = self.denial.evidence_items.count()
        winnability = (evidence_count / 5.0) * 100 * 0.8 # arbitrary quality multiplier 0.8
        winnability = min(100, max(0, winnability))
        
        value_normalized = min(100, float(self.denial.amount_aed) / 100) # simplified normalization
        priority_rank = (urgency * 0.5) + (winnability * 0.3) + (value_normalized * 0.2)
        
        self.appeal.urgency_score = Decimal(str(round(urgency, 2)))
        self.appeal.winnability_score = Decimal(str(round(winnability, 2)))
        self.appeal.priority_score = Decimal(str(round(priority_rank, 2)))
        self.appeal.save(update_fields=['urgency_score', 'winnability_score', 'priority_score', 'updated_at'])
        
        self.denial.winnability = Decimal(str(round(winnability, 2)))
        self.denial.save(update_fields=['winnability', 'updated_at'])

    def handle_fwa(self):
        """
        WP-93: FWA Detection & Mandatory HICAL Reporting
        Detect FWA flagged denials and file mandatory reports to DHIC.
        """
        from apps.denials.models import HicalReport, RecoveryCase
        import uuid
        
        # If the denial is flagged as Fraud/Waste/Abuse
        if getattr(self.denial, 'fwa_flag', False):
            # HicalReport requires a RecoveryCase in our schema, so we create one for this FWA instance
            recovery = RecoveryCase.objects.create(
                tenant=self.denial.tenant,
                case=self.denial.case,
                reason='FWA',
                amount_aed=self.denial.amount_aed,
                fwa_flag=True,
                hical_required=True
            )
            
            # File HICAL (mock submission)
            mock_hical_ref = f"HICAL-DHIC-{timezone.now().strftime('%Y%m%d')}-{str(uuid.uuid4())[:8]}"
            
            HicalReport.objects.create(
                tenant=self.denial.tenant,
                recovery_case=recovery,
                denial_case=self.denial,
                report_ref=mock_hical_ref,
                submitted_to="DHIC",
                law_reference="DHIC FWA Mandate",
                filed_at=timezone.now(),
                status='FILED' # from HicalStatus.FILED or similar, assuming FILED is valid
            )
            
            # Record submission on denial case
            self.denial.hical_reference = mock_hical_ref
            self.denial.hical_filed_at = timezone.now()
            self.denial.save(update_fields=['hical_reference', 'hical_filed_at', 'updated_at'])
            
            # Escalate the denial case if it's not already closed
            if self.denial.status not in (AppealStatus.WON, AppealStatus.LOST, AppealStatus.CLOSED):
                transition_state(self.denial, AppealStatus.ESCALATED, reason="FWA flagged, HICAL reported, escalated to Compliance.")

    def track_outcome(self):
        """
        WP-92: Outcome Tracking & Impact/ROI Measurement
        Track responses (Won/Lost/Pending) from the payer.
        """
        # In reality, this is triggered by a webhook or Group I (Reconciliation) polling the remittance.
        # We simulate the outcome tracking logic here.
        if self.denial.status != AppealStatus.PENDING:
            return # Only pending appeals get outcomes
            
        # Mock receiving an outcome from DHPO
        mock_outcome = 'WON'
        mock_outcome_amount = self.denial.amount_aed # Full recovery mock
        
        if mock_outcome == 'WON':
            new_status = AppealStatus.WON
            self.appeal.recovered_aed = mock_outcome_amount
            # impact_roi calculation (mock appeal cost of 100 AED for labor/overhead)
            appeal_cost = Decimal("100.00")
            if mock_outcome_amount > 0:
                self.appeal.impact_roi = Decimal(str(round(((mock_outcome_amount - appeal_cost) / appeal_cost) * 100, 2)))
        else:
            new_status = AppealStatus.LOST
            self.appeal.recovered_aed = Decimal("0.00")
            self.appeal.impact_roi = Decimal("-100.00") # 100% loss of investment
            
        # Calculate time to resolution
        if self.appeal.submitted_at:
            days = (timezone.now() - self.appeal.submitted_at).days
            self.appeal.time_to_resolution = days
            
        self.appeal.outcome_at = timezone.now()
        self.appeal.save(update_fields=['recovered_aed', 'impact_roi', 'time_to_resolution', 'outcome_at', 'updated_at'])
        
        transition_state(self.denial, new_status, reason=f"Payer decision received: {mock_outcome}")

    def route_appeal(self):
        """
        WP-96: Skill-Based Routing & Human Escalation Gates
        Route the appeal to the appropriate reviewer queue.
        """
        from apps.denials.models import AppealAssignment
        import uuid
        
        assignment_reason = "Standard Routing"
        assigned_reviewer_id = None
        status = 'ASSIGNED'
        
        # Determine if this needs escalation immediately
        if self.denial.amount_aed > Decimal("50000.00") or getattr(self.denial, 'fwa_flag', False):
            assignment_reason = "Escalated: High Value or FWA"
            status = 'ESCALATED'
            # Assign to senior reviewer (mocking a known UUID for senior)
            assigned_reviewer_id = uuid.uuid4() 
        else:
            # Route by category (mocking different UUIDs for different skills)
            if self.denial.root_cause == 'AUTH':
                assignment_reason = "Routed to Auth Specialist"
                assigned_reviewer_id = uuid.uuid4()
            elif self.denial.root_cause == 'CODE':
                assignment_reason = "Routed to Coding Specialist"
                assigned_reviewer_id = uuid.uuid4()
            else:
                assignment_reason = "Routed to General Reviewer"
                assigned_reviewer_id = uuid.uuid4()

        AppealAssignment.objects.create(
            tenant=self.denial.tenant,
            denial_case=self.denial,
            assigned_reviewer_id=assigned_reviewer_id,
            assignment_reason=assignment_reason,
            status=status
        )

    def submit_appeal(self):
        """
        WP-91: Appeal Submission & Resubmission
        File the signed appeal via EDCH/DHPO adapter (Mocked integration with Group E).
        """
        import uuid
        
        # 1. We assume the reviewer has approved it and state is SUBMITTED
        # 2. Mock calling Group E adapter for transmission
        
        # Mocking the payload ID that Group E would return
        mock_payload_id = uuid.uuid4()
        mock_transaction_ref = f"TXN-APPEAL-{self.denial.id}-{timezone.now().strftime('%Y%m%d')}"
        
        # Update appeal and denial with transmission details
        self.appeal.eclaim_payload_id = mock_payload_id
        self.appeal.transaction_reference = mock_transaction_ref
        self.appeal.submitted_at = timezone.now()
        self.appeal.save(update_fields=['eclaim_payload_id', 'transaction_reference', 'submitted_at', 'updated_at'])
        
        # Transition state to PENDING, waiting for payer decision
        transition_state(self.denial, AppealStatus.PENDING, reason="Submitted to payer via Group E")

    def run_pipeline(self):
        """
        Execute the full automated portion of the appeal pipeline (WP-87 to WP-90, WP-93, WP-96).
        Submission (WP-91) usually occurs after human review.
        """
        self.categorize_denial()
        self.assemble_evidence()
        self.draft_appeal()
        self.score_and_triage()
        self.route_appeal()
        self.handle_fwa()
        # State transitions to DRAFT, awaiting human review
        return self.appeal


@transaction.atomic
def transition_state(denial_case: DenialCase, new_status: str, actor_id=None, actor_name=None, reason=None) -> DenialCase:
    """
    WP-94: State Machine & Case-Transition Contract.
    Enforces valid transitions and records audit trail (WP-95).
    """
    valid_transitions = {
        AppealStatus.DRAFT: [AppealStatus.SUBMITTED, AppealStatus.ESCALATED],
        AppealStatus.SUBMITTED: [AppealStatus.PENDING, AppealStatus.ESCALATED],
        AppealStatus.PENDING: [AppealStatus.WON, AppealStatus.LOST, AppealStatus.ESCALATED],
        AppealStatus.ESCALATED: [AppealStatus.WON, AppealStatus.LOST, AppealStatus.DRAFT, AppealStatus.CLOSED], # DRAFT for refile, closed for archival
        AppealStatus.WON: [AppealStatus.CLOSED],
        AppealStatus.LOST: [AppealStatus.CLOSED, AppealStatus.ESCALATED],
        AppealStatus.CLOSED: [],
    }

    current_status = denial_case.status

    # Any state can go to ESCALATED
    if new_status == AppealStatus.ESCALATED and current_status != AppealStatus.CLOSED:
        pass
    elif new_status not in valid_transitions.get(current_status, []):
        raise ValueError(f"INVALID_STATE_TRANSITION: Cannot transition from {current_status} to {new_status}")

    # Create history event
    from apps.denials.models import DenialCaseHistory
    
    payload = {"reason": reason}
    event_str = json.dumps({"from": current_status, "to": new_status, "reason": reason}, sort_keys=True)
    event_hash = hashlib.sha256(event_str.encode('utf-8')).digest()
    
    # Simple hash chaining: get last event
    last_event = DenialCaseHistory.objects.filter(denial_case=denial_case).order_by('-action_timestamp').first()
    previous_hash = last_event.event_hash if last_event else None

    DenialCaseHistory.objects.create(
        tenant=denial_case.tenant,
        denial_case=denial_case,
        event_type="STATUS_CHANGE",
        from_status=current_status,
        to_status=new_status,
        actor_id=actor_id,
        actor_name=actor_name,
        reason=reason,
        payload=payload,
        previous_hash=previous_hash,
        event_hash=event_hash
    )

    denial_case.status = new_status
    denial_case.appeal_status_updated_at = timezone.now()
    denial_case.save(update_fields=['status', 'appeal_status_updated_at', 'updated_at'])
    
    # Also update appeal status
    appeal = denial_case.appeals.order_by("created_at").first()
    if appeal:
        appeal.status = new_status
        appeal.save(update_fields=['status', 'updated_at'])

    return denial_case


def draft_appeal_with_groq(*, denial_case, context=None):
    """Generate a live appeal letter using Groq or fallback logic."""
    import logging
    import os
    import urllib.request
    import json
    
    log = logging.getLogger(__name__)
    agent = DenialAppealAgent(denial_case)
    agent.categorize_denial()
    agent.assemble_evidence()
    
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    model = os.getenv("GROQ_MODEL", "allam-2-7b").strip()
    
    service_code = (context or {}).get("service_code", "70551")
    denial_code = (context or {}).get("denial_code", denial_case.denial_code_id or "PRCE-002")
    payer_code = (context or {}).get("payer", getattr(denial_case.payer, "payer_code", "DAMAN"))
    variance_amount = (context or {}).get("variance_amount", str(denial_case.amount_aed or "250.00"))
    
    prompt = (
        f"Draft a formal, professional healthcare payer appeal letter for UAE RCM. "
        f"Payer: {payer_code}. Service code: {service_code} (MRI Brain). Denial Code: {denial_code}. "
        f"Underpayment amount: AED {variance_amount}. "
        f"Cite DHA/HAAD regulatory guidelines regarding schedule rate reimbursement and medical necessity. "
        f"Keep the appeal concise, firm, and compliant in 2-3 paragraphs."
    )
    
    if api_key:
        try:
            payload = {
                "model": model,
                "messages": [
                    {
                        "role": "system", 
                        "content": "You are the Medexa Denial Appeal & Recovery Agent drafting formal UAE healthcare insurance appeals. CRITICAL INSTRUCTION: You MUST explicitly cite the specific regulatory rule codes (e.g. [Rule REG-DHA-311], [Rule PRCE-002]) in your appeal letter."
                    },
                    {"role": "user", "content": prompt}
                ],
                "max_tokens": 250,
                "temperature": 0.2,
            }
            req = urllib.request.Request(
                "https://api.groq.com/openai/v1/chat/completions",
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                text = data.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
                if text:
                    agent.appeal.appeal_draft = text
                    agent.appeal.save(update_fields=["appeal_draft", "updated_at"])
                    return text
        except Exception as e:
            log.warning("Groq appeal drafting failed, using fallback: %s", e)
            
    agent.draft_appeal()
    return agent.appeal.appeal_draft

