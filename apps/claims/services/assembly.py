"""
ALP-72 — Assemble Claim + ClaimLines from an attested encounter.
Idempotent: one claim per encounter. Fires Eligibility agent (Agent 1).
"""

from __future__ import annotations

from decimal import Decimal

from django.db import transaction
from django.utils import timezone
from datetime import timedelta

from apps.audit.models import AuditEvent
from apps.claims.exceptions import ClaimAssemblyError
from apps.claims.models import Claim, ClaimLine, Coverage
from apps.claims.services.numbering import next_claim_number
from apps.claims.validators import mask_emirates_id, validate_emirates_id
from apps.encounters.models import AttestedCode, Encounter, ProposedCode


class ClaimAssemblyService:
    @transaction.atomic
    def create_from_attested_encounter(
        self,
        encounter: Encounter,
        *,
        actor=None,
        fire_eligibility: bool = True,
        unit_price_default: Decimal = Decimal("0.00"),
    ) -> tuple[Claim, bool]:
        """
        Returns (claim, created).
        created=False when claim already exists for this encounter (idempotent).
        """
        existing = Claim.objects.filter(encounter=encounter).select_for_update().first()
        if existing:
            return existing, False

        self._validate_preconditions(encounter)

        coverage = self._resolve_coverage(encounter)
        payer = coverage.payer
        service_date = (
            encounter.encounter_date.date()
            if encounter.encounter_date
            else timezone.localdate()
        )

        attested = list(
            encounter.attested_codes.filter(
                status__in=[AttestedCode.Status.ACCEPTED, AttestedCode.Status.MODIFIED]
            ).order_by("id")
        )

        claim = Claim.objects.create(
            organization=encounter.organization,
            facility=encounter.facility,
            patient=encounter.patient,
            payer=payer,
            coverage=coverage,
            encounter=encounter,
            claim_number=next_claim_number(organization_id=encounter.organization_id),
            claim_type=(
                Claim.ClaimType.INPATIENT
                if encounter.care_setting == Encounter.CareSetting.INPATIENT
                else Claim.ClaimType.OUTPATIENT
            ),
            status=Claim.Status.READY_FOR_ELIGIBILITY,
            pipeline_stage=Claim.PipelineStage.AI_AGENT,
            agent_stage="eligibility",
            journey_percent=10,
            service_date=service_date,
            procedure_summary=self._procedure_summary(attested),
            sla_due_at=timezone.now()
            + timedelta(minutes=payer.default_sla_minutes or 240),
            total_amount=Decimal("0.00"),
            currency="AED",
            created_by=actor if getattr(actor, "pk", None) else None,
        )

        total = Decimal("0.00")
        line_no = 0
        cpt_lines = [a for a in attested if a.code_system == ProposedCode.CodeSystem.CPT]
        icd_codes = [
            a.code for a in attested if a.code_system == ProposedCode.CodeSystem.ICD10
        ]
        primary_icd = icd_codes[0] if icd_codes else ""

        # Prefer one line per CPT; if no CPT, one line from primary ICD
        sources = cpt_lines or attested[:1]
        for attested_code in sources:
            line_no += 1
            is_cpt = attested_code.code_system == ProposedCode.CodeSystem.CPT
            billed = unit_price_default
            line = ClaimLine.objects.create(
                claim=claim,
                line_number=line_no,
                cpt_code=attested_code.code if is_cpt else "",
                modifier="",
                icd10_code=primary_icd,
                icd_codes=icd_codes,
                description=attested_code.description,
                units=Decimal("1.00"),
                unit_price=billed,
                billed_amount=billed,
                paid_amount=Decimal("0.00"),
                variance=billed,
                line_status=ClaimLine.LineStatus.OPEN,
                attested_code=attested_code,
            )
            total += line.billed_amount

        claim.total_amount = total
        claim.save(update_fields=["total_amount", "updated_at"])

        # Seed journey history without going through FSM (initial state)
        from apps.claims.models import ClaimStatusHistory

        ClaimStatusHistory.objects.create(
            claim=claim,
            from_status="",
            to_status=Claim.Status.READY_FOR_ELIGIBILITY,
            from_stage="",
            to_stage=Claim.PipelineStage.AI_AGENT,
            changed_by=actor if getattr(actor, "pk", None) else None,
            reason="Claim assembled from attested encounter",
            source="assembly",
        )

        encounter.status = Encounter.Status.CLAIM_GENERATED
        encounter.save(update_fields=["status", "updated_at"])

        AuditEvent.objects.create(
            organization=claim.organization,
            actor=actor if getattr(actor, "pk", None) else None,
            actor_type="user" if getattr(actor, "pk", None) else "system",
            action="claim.generated_from_encounter",
            entity_type="Claim",
            entity_id=str(claim.pk),
            claim_id=claim.claim_number,
            payload={
                "encounter_id": encounter.pk,
                "line_count": line_no,
                "emirates_id_masked": mask_emirates_id(encounter.patient.emirates_id),
            },
        )

        if fire_eligibility:
            from apps.claims.services.eligibility_kickoff import kickoff_eligibility_agent

            kickoff_eligibility_agent(claim, actor=actor)

        return claim, True

    def _validate_preconditions(self, encounter: Encounter) -> None:
        if encounter.status not in (
            Encounter.Status.ATTESTED,
            Encounter.Status.CLAIM_GENERATED,
        ):
            # Allow ATTESTED only for new generation; CLAIM_GENERATED handled by idempotency
            if encounter.status != Encounter.Status.ATTESTED:
                raise ClaimAssemblyError(
                    f"Encounter must be attested before claim generation "
                    f"(current status={encounter.status})."
                )

        patient = encounter.patient
        try:
            validate_emirates_id(patient.emirates_id, required=True)
        except Exception as exc:
            raise ClaimAssemblyError(str(exc)) from exc

        accepted = encounter.attested_codes.filter(
            status__in=[AttestedCode.Status.ACCEPTED, AttestedCode.Status.MODIFIED]
        ).exists()
        if not accepted:
            raise ClaimAssemblyError(
                "Encounter has no accepted/modified attested codes."
            )

        if not patient.coverages.filter(status=Coverage.Status.ACTIVE).exists():
            raise ClaimAssemblyError(
                "Patient needs an active Coverage (payer + member_id) before claim generation."
            )

    def _resolve_coverage(self, encounter: Encounter) -> Coverage:
        coverage = (
            encounter.patient.coverages.filter(status=Coverage.Status.ACTIVE)
            .select_related("payer")
            .order_by("-effective_from", "-id")
            .first()
        )
        if coverage is None:
            raise ClaimAssemblyError("No active coverage found for patient.")
        return coverage

    def _procedure_summary(self, attested: list[AttestedCode]) -> str:
        for a in attested:
            if a.code_system == ProposedCode.CodeSystem.CPT and a.description:
                return a.description[:512]
        if attested:
            return (attested[0].description or attested[0].code)[:512]
        return ""


claim_assembly_service = ClaimAssemblyService()
