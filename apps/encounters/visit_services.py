from dataclasses import dataclass
from datetime import datetime
import unicodedata
from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.accounts.models import Facility
from apps.claims.models import Coverage, Patient
from apps.claims.validators import EmiratesIdValidationError, validate_emirates_id
from apps.common.encryption import hash_value
from apps.common.enums import EligibilityOutcome
from apps.eligibility.contracts import API_TO_VISIT_TYPE
from apps.eligibility.terminology import RequestedServiceValidationError, parse_requested_service
from .models import Visit


class VisitDomainError(ValueError):
    def __init__(self, code, message, http_status=400):
        super().__init__(message)
        self.code, self.message, self.http_status = code, message, http_status


@dataclass(frozen=True, slots=True)
class CreateVisitResult:
    visit: Visit
    reused: bool


def normalize_department(value):
    display = " ".join(unicodedata.normalize("NFKC", str(value or "")).split())
    if not display:
        raise VisitDomainError("INVALID_DEPARTMENT", "Department is required.")
    if len(display) > 128:
        raise VisitDomainError("INVALID_DEPARTMENT", "Department must be 128 characters or fewer.")
    return display, display.casefold()


class VisitService:
    queryset = Visit.objects.select_related("tenant", "patient", "coverage", "checked_in_by")

    def list(self, tenant_id):
        return self.queryset.filter(tenant_id=tenant_id).order_by("-checked_in_at")

    def get(self, tenant_id, visit_id):
        return self.queryset.filter(tenant_id=tenant_id, id=visit_id).first()

    def create_or_reuse(self, *, tenant_id, user, emirates_id, coverage_id, coverage_supplied,
                        facility_id, department, visit_type, service_type,
                        service_context_source="MANUAL", checked_in_at: datetime | None = None):
        try:
            emirates_id = validate_emirates_id(emirates_id)
        except EmiratesIdValidationError as exc:
            raise VisitDomainError("INVALID_EMIRATES_ID", str(exc)) from exc
        department, department_key = normalize_department(department)
        internal_visit_type = API_TO_VISIT_TYPE.get(str(visit_type))
        if internal_visit_type is None:
            raise VisitDomainError("INVALID_VISIT_TYPE", "Visit type is not canonical.")
        try:
            service = parse_requested_service(service_type)
        except RequestedServiceValidationError as exc:
            raise VisitDomainError("INVALID_SERVICE_TYPE", str(exc)) from exc
        facility_id = str(facility_id or "").strip()
        if not facility_id:
            raise VisitDomainError("FACILITY_REQUIRED", "facilityId is required.")
        if not Facility.objects.filter(
            tenant_id=tenant_id, code=facility_id, active=True
        ).exists():
            raise VisitDomainError(
                "FACILITY_NOT_FOUND",
                "The selected facility is not active for this tenant.",
                404,
            )
        patient = Patient.objects.filter(tenant_id=tenant_id, emirates_id_hash=hash_value(emirates_id)).first()
        if patient is None:
            raise VisitDomainError("PATIENT_NOT_FOUND", "No patient was found for the supplied Emirates ID.", 404)
        if coverage_supplied:
            coverage = None if coverage_id is None else Coverage.objects.filter(id=coverage_id, tenant_id=tenant_id, patient=patient).first()
            if coverage_id is not None and coverage is None:
                raise VisitDomainError("COVERAGE_NOT_FOUND", "Coverage was not found for this patient.", 404)
        else:
            candidates = list(Coverage.objects.filter(tenant_id=tenant_id, patient=patient).order_by("-created_at")[:2])
            if len(candidates) != 1:
                code = "COVERAGE_NOT_RESOLVED" if not candidates else "MULTIPLE_ACTIVE_COVERAGES"
                raise VisitDomainError(code, "Coverage requires an explicit selection.", 409 if candidates else 400)
            coverage = candidates[0]
        checked_in_at = checked_in_at or timezone.now()
        registered_on = timezone.localtime(checked_in_at).date()
        lookup = dict(tenant_id=tenant_id, patient=patient, department_key=department_key, registered_on=registered_on)
        defaults = dict(
            coverage=coverage, facility_id=facility_id, department=department,
            requested_cpt_code=service.cpt_code, service_description=service.description,
            benefit_category=service.benefit_category, service_context_source=service_context_source,
            visit_type=internal_visit_type, checked_in_at=checked_in_at, checked_in_by=user,
            eligibility_state=EligibilityOutcome.PENDING,
        )
        try:
            with transaction.atomic():
                visit, created = Visit.objects.get_or_create(**lookup, defaults=defaults)
        except IntegrityError:
            visit, created = Visit.objects.get(**lookup), False
        if not created and (visit.coverage_id != getattr(coverage, "id", None) or (visit.requested_cpt_code and visit.requested_cpt_code != service.cpt_code)):
            raise VisitDomainError("VISIT_CONTEXT_CONFLICT", "The same-day department Visit uses different coverage or service context.", 409)
        return CreateVisitResult(visit, reused=not created)
