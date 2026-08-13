"""
WP-35 — `case` (+ diagnosis[] + service_line[] + activity_observation[])
<-> FHIR Claim mapper.

Read-only (`to_fhir` only, no `apply_fhir_to_case`): a FHIR Claim is what
Group H submits *outward*, not something Medexa ever receives and must turn
back into a `case` aggregate — case creation is owned by the intake/workflow
agents (Groups A-C). This mirrors the README's "not every resource needs a
reverse mapper" note (e.g. append-only `audit_event`).
"""
from __future__ import annotations

from decimal import Decimal

from apps.claims.models import Case, Patient
from apps.common.enums import BillingStatus, DiagnosisType, WorkflowStep
from apps.group_d.constants import code_systems as codesys
from apps.group_d.constants import identifier_systems as idsys
from apps.group_d.mappers.procedure_mapper import CODE_SYSTEM_DB_TO_FHIR
from apps.group_d.types.base import CodeableConcept, Coding, Identifier, Meta, Money, Period, Quantity, Reference, dump
from apps.group_d.types.claim import (
    PROFILE_URL,
    PROFILE_VERSION,
    ClaimDiagnosis,
    ClaimInsurance,
    ClaimItem,
    ClaimProcedure,
    ClaimSupportingInfo,
    FhirClaim,
)

# Not every DHA/eClaimLink claim type applies here; Medexa's Case is
# specifically an outpatient work-item (Case docstring), so "professional"
# is a fixed Medexa convention, not something read off the row.
DEFAULT_CLAIM_TYPE_CODE = "professional"

DRAFT_BILLING_STATUSES = {
    BillingStatus.NOT_STARTED,
    BillingStatus.SERVICE_DELIVERED,
    BillingStatus.CODING,
    BillingStatus.CLAIM_READY,
}


def _patient_reference(patient: Patient) -> Reference:
    return Reference(
        reference=f"Patient/{patient.fhir_patient_id or patient.id}",
        identifier=Identifier(system=idsys.PATIENT_ID, value=str(patient.id)),
    )


def to_fhir(case: Case) -> dict:  # noqa: C901 - composite assembly, kept linear for readability
    """`case` aggregate -> canonical FHIR Claim dict."""
    patient = case.patient
    coverage = case.coverage
    diagnoses = list(case.diagnoses.order_by("ordinal"))
    service_lines = list(case.service_lines.all())

    claim_diagnoses: list[ClaimDiagnosis] = []
    for diagnosis in diagnoses:
        type_codes: list[CodeableConcept] = []
        # Only "principal" has a matching ex-diagnosistype code; DB's
        # "Secondary" has no equivalent standard code, so it is left
        # untyped rather than inventing a nonstandard one.
        if diagnosis.type == DiagnosisType.PRINCIPAL:
            type_codes = [CodeableConcept(coding=[Coding(system=codesys.EX_DIAGNOSISTYPE, code="principal")])]
        claim_diagnoses.append(
            ClaimDiagnosis(
                sequence=diagnosis.ordinal,
                diagnosisReference=Reference(
                    reference=f"Condition/{diagnosis.id}",
                    identifier=Identifier(system=idsys.CONDITION_ID, value=str(diagnosis.id)),
                ),
                type=type_codes,
            )
        )

    encounter_refs: list[Reference] = []
    if case.encounter_id:
        encounter = case.encounter
        encounter_refs = [
            Reference(
                reference=f"Encounter/{encounter.fhir_encounter_id or encounter.id}",
                identifier=Identifier(system=idsys.ENCOUNTER_ID, value=str(encounter.id)),
            )
        ]

    supporting_info: list[ClaimSupportingInfo] = []
    info_sequences_by_service_line: dict = {}
    seq = 1
    for service_line in service_lines:
        for obs in service_line.observations.all():
            supporting_info.append(
                ClaimSupportingInfo(
                    sequence=seq,
                    category=CodeableConcept(text=obs.obs_type),
                    code=CodeableConcept(
                        coding=[Coding(system=codesys.REF_OBSERVATION_CODE, code=obs.code_id, display=obs.code.description)]
                    ),
                    valueString=obs.value,
                )
            )
            info_sequences_by_service_line.setdefault(service_line.id, []).append(seq)
            seq += 1

    claim_procedures: list[ClaimProcedure] = []
    claim_items: list[ClaimItem] = []
    for idx, service_line in enumerate(service_lines, start=1):
        claim_procedures.append(
            ClaimProcedure(
                sequence=idx,
                procedureReference=Reference(
                    reference=f"Procedure/{service_line.id}",
                    identifier=Identifier(system=idsys.PROCEDURE_ID, value=str(service_line.id)),
                ),
            )
        )
        code_system = CODE_SYSTEM_DB_TO_FHIR.get(service_line.code_system, codesys.CPT)
        quantity = float(service_line.quantity)
        claim_items.append(
            ClaimItem(
                sequence=idx,
                productOrService=CodeableConcept(
                    coding=[Coding(system=code_system, code=service_line.code_id, display=service_line.description)],
                    text=service_line.description,
                ),
                procedureSequence=[idx],
                informationSequence=info_sequences_by_service_line.get(service_line.id, []),
                encounter=encounter_refs,
                quantity=Quantity(value=quantity),
                unitPrice=Money(value=float(service_line.net_aed) / quantity) if quantity else None,
                net=Money(value=float(service_line.net_aed)),
            )
        )

    total_net = sum((sl.net_aed for sl in service_lines), Decimal("0"))

    billable_period = None
    if case.encounter_id and case.encounter.start_at:
        billable_period = Period(
            start=case.encounter.start_at.isoformat(),
            end=case.encounter.end_at.isoformat() if case.encounter.end_at else None,
        )

    use = "preauthorization" if case.workflow_step == WorkflowStep.PRE_AUTHORIZATION else "claim"
    status = "draft" if case.billing_status in DRAFT_BILLING_STATUSES else "active"

    resource = FhirClaim(
        id=str(case.id),
        meta=Meta(versionId=PROFILE_VERSION, profile=[PROFILE_URL]),
        identifier=[Identifier(system=idsys.CASE_REF, value=case.case_ref, use="usual")],
        status=status,
        type=CodeableConcept(coding=[Coding(system=codesys.CLAIM_TYPE, code=DEFAULT_CLAIM_TYPE_CODE)]),
        use=use,
        patient=_patient_reference(patient),
        created=case.created_at.isoformat(),
        insurer=Reference(
            identifier=Identifier(system=codesys.PAYER, value=case.payer.payer_code),
            display=case.payer.name,
        ),
        billablePeriod=billable_period,
        total=Money(value=float(total_net)) if service_lines else None,
        diagnosis=claim_diagnoses,
        procedure=claim_procedures,
        insurance=[
            ClaimInsurance(
                sequence=1,
                focal=True,
                coverage=Reference(
                    reference=f"Coverage/{coverage.fhir_coverage_id or coverage.id}",
                    identifier=Identifier(system=idsys.COVERAGE_ID, value=str(coverage.id)),
                ),
            )
        ],
        supportingInfo=supporting_info,
        item=claim_items,
    )
    return dump(resource)
