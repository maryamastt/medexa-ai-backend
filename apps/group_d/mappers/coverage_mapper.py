"""
WP-33 — `coverage` <-> FHIR Coverage mapper.

Resolves `payer` (required) and `tpa` (optional) as logical `payor`
references (LLD §3.3.13) since Group D doesn't implement a canonical
Organization resource. `to_fhir` decrypts member/policy identifiers via the
Coverage model's own get_*/set_* helpers, the same trust boundary
patient_mapper.py relies on.
"""
from __future__ import annotations

import datetime as dt

from apps.claims.models import Coverage
from apps.group_d.constants import code_systems as codesys
from apps.group_d.constants import identifier_systems as idsys
from apps.group_d.types.base import (
    CodeableConcept,
    Coding,
    Extension,
    Identifier,
    Meta,
    Money,
    Period,
    Reference,
    dump,
)
from apps.group_d.types.coverage import (
    PROFILE_URL,
    PROFILE_VERSION,
    CoverageClass,
    CoverageCostToBeneficiary,
    FhirCoverage,
)

# FHIR R4 Coverage.status has no direct "Unknown" equivalent; "draft" is the
# closest neutral status (not yet confirmed) rather than the error-implying
# "entered-in-error". This mapping is a Medexa convention, not an HL7 one.
STATUS_DB_TO_FHIR = {
    "Active": "active",
    "Inactive": "cancelled",
    "Lapsed": "cancelled",
    "Unknown": "draft",
}
STATUS_FHIR_TO_DB = {
    "active": "Active",
    "cancelled": "Lapsed",
    "draft": "Unknown",
    "entered-in-error": "Unknown",
}


def _patient_reference(patient) -> Reference:
    return Reference(
        reference=f"Patient/{patient.fhir_patient_id or patient.id}",
        identifier=Identifier(system=idsys.PATIENT_ID, value=str(patient.id)),
    )


def to_fhir(coverage: Coverage) -> dict:
    """`coverage` row -> canonical FHIR Coverage dict (no ciphertext)."""
    identifiers: list[Identifier] = [
        Identifier(system=idsys.COVERAGE_ID, value=str(coverage.id), use="usual"),
    ]
    member_id = coverage.get_member_id()
    if member_id:
        identifiers.append(Identifier(system=idsys.MEMBER_ID, value=member_id, use="official"))
    policy_number = coverage.get_policy_number()
    if policy_number:
        identifiers.append(Identifier(system=idsys.POLICY_NUMBER, value=policy_number, use="secondary"))

    payors = [
        Reference(
            type="Payer",
            identifier=Identifier(system=codesys.PAYER, value=coverage.payer.payer_code),
            display=coverage.payer.name,
        )
    ]
    if coverage.tpa_id:
        payors.append(
            Reference(
                type="Tpa",
                identifier=Identifier(system=codesys.TPA, value=coverage.tpa.tpa_code),
                display=coverage.tpa.name,
            )
        )

    coverage_classes: list[CoverageClass] = []
    if coverage.package_name_id:
        coverage_classes.append(
            CoverageClass(
                type=CodeableConcept(text="Benefit Package"),
                value=coverage.package_name_id,
                name=coverage.package_name.description if coverage.package_name else None,
            )
        )
    if coverage.plan_name:
        coverage_classes.append(
            CoverageClass(type=CodeableConcept(text="plan"), value=coverage.plan_name)
        )
    if coverage.contract:
        coverage_classes.append(
            CoverageClass(type=CodeableConcept(text="contract"), value=coverage.contract)
        )

    cost_to_beneficiary: list[CoverageCostToBeneficiary] = []
    if coverage.deductible_aed is not None:
        cost_to_beneficiary.append(
            CoverageCostToBeneficiary(
                type=CodeableConcept(
                    coding=[Coding(system=codesys.COVERAGE_COPAY_TYPE, code="deductible")]
                ),
                valueMoney=Money(value=float(coverage.deductible_aed)),
            )
        )
    if coverage.deductible_remaining_aed is not None:
        cost_to_beneficiary.append(
            CoverageCostToBeneficiary(
                type=CodeableConcept(text="deductible-remaining"),
                valueMoney=Money(value=float(coverage.deductible_remaining_aed)),
            )
        )

    extensions: list[Extension] = []
    extensions.append(
        Extension(
            url=codesys.COVERAGE_NETWORK_STATUS_EXTENSION,
            valueString=coverage.network_status,
        )
    )
    if coverage.policy_start_date:
        extensions.append(
            Extension(
                url=codesys.COVERAGE_POLICY_START_DATE_EXTENSION,
                valueDate=coverage.policy_start_date.isoformat(),
            )
        )
    if coverage.renewal_date:
        extensions.append(
            Extension(
                url=codesys.COVERAGE_RENEWAL_DATE_EXTENSION,
                valueDate=coverage.renewal_date.isoformat(),
            )
        )
    if coverage.expiry_date:
        extensions.append(
            Extension(
                url=codesys.COVERAGE_EXPIRY_DATE_EXTENSION,
                valueDate=coverage.expiry_date.isoformat(),
            )
        )
    if coverage.gross_premium_aed is not None:
        extensions.append(
            Extension(
                url=codesys.COVERAGE_GROSS_PREMIUM_EXTENSION,
                valueDecimal=float(coverage.gross_premium_aed),
            )
        )
    if coverage.policy_holder:
        extensions.append(
            Extension(url=codesys.COVERAGE_POLICY_HOLDER_EXTENSION, valueString=coverage.policy_holder)
        )
    if coverage.company_id:
        extensions.append(
            Extension(url=codesys.COVERAGE_COMPANY_ID_EXTENSION, valueString=coverage.company_id)
        )
    if coverage.relation_to:
        extensions.append(
            Extension(url=codesys.COVERAGE_RELATION_TO_EXTENSION, valueString=coverage.relation_to)
        )
    if coverage.referral_required is not None:
        extensions.append(
            Extension(
                url=codesys.COVERAGE_REFERRAL_REQUIRED_EXTENSION,
                valueBoolean=coverage.referral_required,
            )
        )

    patient_ref = _patient_reference(coverage.patient)

    resource = FhirCoverage(
        id=coverage.fhir_coverage_id or str(coverage.id),
        meta=Meta(versionId=PROFILE_VERSION, profile=[PROFILE_URL]),
        identifier=identifiers,
        status=STATUS_DB_TO_FHIR.get(coverage.status, "draft"),
        type=CodeableConcept(text=coverage.coverage_type) if coverage.coverage_type else None,
        subscriber=patient_ref,
        subscriberId=member_id,
        beneficiary=patient_ref,
        relationship=CodeableConcept(text=coverage.relation) if coverage.relation else None,
        period=Period(
            start=coverage.effective_from.isoformat() if coverage.effective_from else None,
            end=coverage.effective_to.isoformat() if coverage.effective_to else None,
        )
        if (coverage.effective_from or coverage.effective_to)
        else None,
        payor=payors,
        **{"class": coverage_classes},
        costToBeneficiary=cost_to_beneficiary,
        extension=extensions,
    )
    return dump(resource)


def _identifier_value(resource: dict, system: str) -> str | None:
    for ident in resource.get("identifier", []):
        if ident.get("system") == system:
            return ident.get("value")
    return None


def _extension_value(resource: dict, url: str) -> dict | None:
    for ext in resource.get("extension", []):
        if ext.get("url") == url:
            return ext
    return None


def apply_fhir_to_coverage(
    resource: dict, *, tenant, patient, payer, tpa=None, package=None, existing: Coverage | None = None
) -> Coverage:
    """
    Canonical FHIR Coverage dict -> unsaved/updated `coverage` row.

    `patient`, `payer`, `tpa`, `package` are resolved DB rows — Group D has no
    canonical Organization resource, so payor/beneficiary references can't be
    dereferenced without help from the caller (mirrors how Group R intake
    already has these rows in hand when constructing a Coverage).
    """
    coverage = existing or Coverage(tenant=tenant)
    coverage.tenant = tenant
    coverage.patient = patient
    coverage.payer = payer
    coverage.tpa = tpa

    member_id = _identifier_value(resource, idsys.MEMBER_ID)
    if member_id:
        coverage.set_member_id(member_id)

    policy_number = _identifier_value(resource, idsys.POLICY_NUMBER)
    if policy_number:
        coverage.set_policy_number(policy_number)

    coverage.status = STATUS_FHIR_TO_DB.get(resource.get("status"), "Unknown")

    type_concept = resource.get("type")
    if type_concept:
        coverage.coverage_type = type_concept.get("text")

    relationship = resource.get("relationship")
    if relationship:
        coverage.relation = relationship.get("text")

    period = resource.get("period") or {}
    if period.get("start"):
        coverage.effective_from = dt.date.fromisoformat(period["start"])
    if period.get("end"):
        coverage.effective_to = dt.date.fromisoformat(period["end"])

    for cls in resource.get("class", []):
        cls_type = (cls.get("type") or {}).get("text")
        if cls_type == "Benefit Package":
            coverage.package_name = package
        elif cls_type == "plan":
            coverage.plan_name = cls.get("value")
        elif cls_type == "contract":
            coverage.contract = cls.get("value")

    for cost in resource.get("costToBeneficiary", []):
        cost_type = cost.get("type") or {}
        money = cost.get("valueMoney") or {}
        if any(c.get("code") == "deductible" for c in cost_type.get("coding", [])):
            coverage.deductible_aed = money.get("value")
        elif cost_type.get("text") == "deductible-remaining":
            coverage.deductible_remaining_aed = money.get("value")

    network_ext = _extension_value(resource, codesys.COVERAGE_NETWORK_STATUS_EXTENSION)
    if network_ext:
        coverage.network_status = network_ext.get("valueString")

    date_fields = {
        codesys.COVERAGE_POLICY_START_DATE_EXTENSION: "policy_start_date",
        codesys.COVERAGE_RENEWAL_DATE_EXTENSION: "renewal_date",
        codesys.COVERAGE_EXPIRY_DATE_EXTENSION: "expiry_date",
    }
    for url, field_name in date_fields.items():
        ext = _extension_value(resource, url)
        if ext and ext.get("valueDate"):
            setattr(coverage, field_name, dt.date.fromisoformat(ext["valueDate"]))

    gross_premium_ext = _extension_value(resource, codesys.COVERAGE_GROSS_PREMIUM_EXTENSION)
    if gross_premium_ext and gross_premium_ext.get("valueDecimal") is not None:
        coverage.gross_premium_aed = gross_premium_ext["valueDecimal"]

    text_extension_fields = {
        codesys.COVERAGE_POLICY_HOLDER_EXTENSION: "policy_holder",
        codesys.COVERAGE_COMPANY_ID_EXTENSION: "company_id",
        codesys.COVERAGE_RELATION_TO_EXTENSION: "relation_to",
    }
    for url, field_name in text_extension_fields.items():
        ext = _extension_value(resource, url)
        if ext and ext.get("valueString"):
            setattr(coverage, field_name, ext["valueString"])

    referral_ext = _extension_value(resource, codesys.COVERAGE_REFERRAL_REQUIRED_EXTENSION)
    if referral_ext and referral_ext.get("valueBoolean") is not None:
        coverage.referral_required = referral_ext["valueBoolean"]

    resource_id = resource.get("id")
    if resource_id:
        coverage.fhir_coverage_id = resource_id

    return coverage
