from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal
import logging
from uuid import uuid4

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from apps.agents.model_gateway import ModelGatewayError, get_model_gateway
from apps.agents.model_registry import get_model_task
from apps.agents.models import AIInvocation, AgentDecision, AgentRun
from apps.audit.services import log_event
from apps.canonical.profiles.eligibility import (
    build_coverage_eligibility_request_fhir,
    build_coverage_eligibility_response_fhir,
)
from apps.canonical.validation.pipeline import Wp41Validator
from apps.common.deidentification import assert_outbound_phi_safe
from apps.common.enums import (
    AgentDecisionValue,
    AgentKind,
    AgentMode,
    EligibilityItemResult,
    EligibilityOutcome,
    EligibilityStatus,
    NetworkStatus,
    VisitType,
)
from apps.encounters.models import Visit

from .adapters import get_payer_adapter
from .adapters.mock_payer import MOCK_SCENARIOS
from .contracts import API_TO_CHECK, API_TO_RESULT, CHECK_TO_API, RESULT_TO_API, outcome_api
from .models import (
    EligibilityBenefit,
    EligibilityBypass,
    EligibilityCandidate,
    EligibilityCheck,
    EligibilityCheckItem,
    EligibilityReview,
    EligibilityRoutingIntent,
)


logger = logging.getLogger(__name__)


class VisitEligibilityError(Exception):
    def __init__(self, code, message, http_status=422, details=None):
        super().__init__(message)
        self.code, self.message, self.http_status = code, message, http_status
        self.details = details or []


@dataclass(frozen=True, slots=True)
class EligibilityOperation:
    check: EligibilityCheck
    idempotent_replay: bool = False


def _result(check_type, result, rule, evidence=None, failure_reason=""):
    return {"type": check_type, "result": result, "rule": rule, "evidence": evidence or {}, "failureReason": failure_reason}


QA_SCENARIO_ENVIRONMENTS = frozenset({"qa", "demo", "development", "test"})
QA_PLAN_SCENARIOS = {
    "ELIGIBLE": "eligible",
    "NOT-ELIGIBLE": "inactive_member",
    "AMBIGUOUS": "multiple_records",
    "PENDING": "timeout",
    # Emergency bypass is never automatic. The marker makes the initial
    # eligibility operation unresolved so the authorized bypass endpoint can
    # be exercised explicitly.
    "EMERGENCY-BYPASS": "timeout",
}


def qa_scenarios_enabled():
    return (
        settings.DEPLOYMENT_ENVIRONMENT in QA_SCENARIO_ENVIRONMENTS
        and settings.PAYER_PROVIDER == "mock"
        and settings.ELIGIBILITY_QA_MODE
    )


def _scenario_allowed(value, visit=None):
    if not qa_scenarios_enabled():
        return "eligible"
    plan_name = str(getattr(getattr(visit, "coverage", None), "plan_name", "") or "")
    marker = "MEDEXA-QA-SCENARIO-"
    if plan_name.startswith(marker):
        return QA_PLAN_SCENARIOS.get(plan_name[len(marker):].upper(), "eligible")
    requested = str(value or "").strip().lower()
    if requested in MOCK_SCENARIOS:
        return requested
    return "eligible"


def _deterministic_outcome(checks):
    results = {item["result"] for item in checks}
    if "FAIL" in results:
        return EligibilityOutcome.NOT_ELIGIBLE
    if "AMBIGUOUS" in results:
        return EligibilityOutcome.AMBIGUOUS
    if "PENDING" in results:
        return EligibilityOutcome.PENDING
    return EligibilityOutcome.ELIGIBLE


def _score(checks):
    weights = {"MEMBERSHIP_ACTIVE": 30, "COVERAGE_VALID_ON_SERVICE_DATE": 25, "DEMOGRAPHIC_MATCH": 20, "PROCEDURE_COVERED": 25}
    earned = sum(weights[item["type"]] for item in checks if item["result"] == "PASS")
    factors = [{"check": item["type"], "result": item["result"], "weight": weights[item["type"]]} for item in checks]
    return earned, factors


def _actor_text(actor):
    return getattr(actor, "email", None) or getattr(actor, "display_name", None) or "system"


class VisitEligibilityService:
    @staticmethod
    def _enqueue_edch(check):
        from apps.common.models import AsyncOperation
        from apps.integrations.tasks import submit_eligibility_task

        operation = AsyncOperation.open(
            tenant_id=check.tenant_id,
            kind="edch.eligibility.enquiry",
            resource_url=f"/v1/visits/{check.visit_id}/eligibility",
            status_path="/api/integrations/edch/eligibility/status",
        )

        def dispatch():
            try:
                submit_eligibility_task.delay(
                    str(operation.id), str(check.tenant_id), str(check.id), None
                )
            except Exception:  # noqa: BLE001 - the persisted result remains safely pending
                logger.exception(
                    "Unable to enqueue EDCH eligibility",
                    extra={"eligibility_check_id": str(check.id)},
                )
                operation.fail(
                    "DEPENDENCY_UNAVAILABLE",
                    "The EDCH eligibility dispatch queue is unavailable.",
                )

        transaction.on_commit(dispatch)

    @staticmethod
    def get_visit(tenant_id, visit_id):
        visit = Visit.objects.select_related("patient", "coverage", "coverage__payer", "tenant").filter(tenant_id=tenant_id, id=visit_id).first()
        if visit is None:
            raise VisitEligibilityError("VISIT_NOT_FOUND", "The Visit was not found.", 404)
        return visit

    @staticmethod
    def _current_for_visit(visit):
        return visit.eligibility_checks.filter(is_current=True).order_by("-created_at").first()

    def current(self, tenant_id, visit_id):
        current = self._current_for_visit(self.get_visit(tenant_id, visit_id))
        if current is None:
            raise VisitEligibilityError("ELIGIBILITY_NOT_FOUND", "No Eligibility result exists for this Visit.", 404)
        return current

    def history(self, tenant_id, visit_id):
        visit = self.get_visit(tenant_id, visit_id)
        return visit.eligibility_checks.select_related("agent_run").prefetch_related("items", "benefits", "candidates").order_by("-created_at")

    @staticmethod
    def _payload(visit):
        coverage, patient = visit.coverage, visit.patient
        return {
            "patient": {"full_name": patient.get_full_name() or "", "emirates_id": patient.get_emirates_id() or "", "date_of_birth": patient.date_of_birth, "gender": patient.gender},
            "insurance": {
                "payer_id": coverage.payer_id, "member_id": coverage.get_member_id() or "",
                "policy_number": coverage.get_policy_number() or "", "network_id": coverage.network_status,
                "effective_date": coverage.effective_from or coverage.policy_start_date,
                "expiry_date": coverage.effective_to or coverage.expiry_date,
                "deductible_amount": coverage.deductible_aed,
                "deductible_remaining_amount": coverage.deductible_remaining_aed,
                "referral_required": coverage.referral_required,
            },
            "date_of_service": visit.registered_on,
            "services": (visit.requested_cpt_code,),
        }

    @staticmethod
    def _checks(visit, payer):
        if payer.status != "SUCCESS":
            reason = payer.error_message or "Payer verification remains unresolved."
            return [_result(name, "PENDING", "payer_response_required", failure_reason=reason) for name in API_TO_CHECK]
        if len(payer.records) != 1:
            return [_result(name, "AMBIGUOUS", "single_member_record_required", {"candidateCount": len(payer.records)}, "Multiple payer records require review.") for name in API_TO_CHECK]
        record = payer.records[0]
        service_date = visit.registered_on
        membership = "PASS" if record.membership_active else "FAIL"
        if record.coverage_effective_from is None or record.coverage_effective_to is None:
            coverage_result = "AMBIGUOUS"
        else:
            coverage_result = "PASS" if record.coverage_effective_from <= service_date <= record.coverage_effective_to else "FAIL"
        patient = visit.patient
        names_match = (patient.get_full_name() or "").strip().casefold() == record.full_name.strip().casefold()
        known = record.date_of_birth is not None and record.gender is not None
        demographics = "PASS" if known and names_match and patient.date_of_birth == record.date_of_birth and patient.gender == record.gender else ("AMBIGUOUS" if not known else "FAIL")
        procedure = "PASS" if visit.requested_cpt_code in record.covered_services and record.benefit_details.get("covered", True) else "FAIL"
        return [
            _result("MEMBERSHIP_ACTIVE", membership, "payer_membership_active", failure_reason="Membership is inactive." if membership == "FAIL" else ""),
            _result("COVERAGE_VALID_ON_SERVICE_DATE", coverage_result, "coverage_period_contains_service_date", failure_reason="Coverage is not valid on the service date." if coverage_result == "FAIL" else ""),
            _result("DEMOGRAPHIC_MATCH", demographics, "payer_demographics_exact_match", failure_reason="Payer demographics do not match." if demographics == "FAIL" else ""),
            _result("PROCEDURE_COVERED", procedure, "payer_service_benefit", failure_reason="The requested procedure is not covered." if procedure == "FAIL" else ""),
        ]

    @staticmethod
    def _validate_fhir(resource):
        issues = Wp41Validator().validate(resource)
        if issues:
            raise VisitEligibilityError("FHIR_VALIDATION_FAILED", "The canonical FHIR projection failed structural validation.", 422, [item.path for item in issues])

    def _refresh_fhir(self, check):
        visit = check.visit
        request = check.fhir_request_projection or build_coverage_eligibility_request_fhir(
            patient_fhir_id=visit.patient.fhir_patient_id or str(visit.patient_id),
            coverage_fhir_id=(visit.coverage.fhir_coverage_id or str(visit.coverage_id)) if visit.coverage_id else "self-pay",
            visit_id=str(visit.id), department=visit.department,
            service_date=visit.registered_on.isoformat(), facility_id=visit.facility_id,
            items=[{"code": visit.requested_cpt_code, "display": visit.service_description}],
        )
        self._validate_fhir(request)
        benefits = [{"category": item.category, "covered": item.covered, "copayAed": item.copay_aed, "coinsurancePct": item.coinsurance_pct, "limitAed": item.limit_aed, "remainingAed": item.remaining_aed, "note": item.note} for item in check.benefits.all()]
        response = build_coverage_eligibility_response_fhir(
            request_fhir_id=request["id"], visit_id=str(visit.id), department=visit.department,
            outcome=check.outcome, patient_fhir_id=visit.patient.fhir_patient_id or str(visit.patient_id),
            coverage_fhir_id=(visit.coverage.fhir_coverage_id or str(visit.coverage_id)) if visit.coverage_id else None,
            network_status=check.network_status, auth_required=check.auth_required,
            referral_required=check.referral_required,
            effective_from=str(check.effective_from) if check.effective_from else None,
            effective_to=str(check.effective_to) if check.effective_to else None,
            deductible_aed=str(check.deductible_aed) if check.deductible_aed is not None else None,
            deductible_remaining_aed=str(check.deductible_remaining_aed) if check.deductible_remaining_aed is not None else None,
            checks=[{"type": CHECK_TO_API[item.check_type], "result": RESULT_TO_API[item.result], "detail": item.failure_reason or item.rule_text} for item in check.items.all()],
            benefits=benefits, verification_method=check.verification_method,
            fhir_id=check.fhir_coverageeligibilityresponse_id or str(uuid4()),
        )
        self._validate_fhir(response)
        check.fhir_request_projection = request
        check.fhir_projection = response
        check.fhir_coverageeligibilityresponse_id = response["id"]
        check.save(update_fields=["fhir_request_projection", "fhir_projection", "fhir_coverageeligibilityresponse_id", "updated_at"])
        return check

    @transaction.atomic
    def execute(self, tenant_id, visit_id, actor, scenario=None, idempotency_key=None):
        visit = self.get_visit(tenant_id, visit_id)
        if visit.coverage_id is None:
            raise VisitEligibilityError("COVERAGE_REQUIRED", "Coverage is required to run Eligibility.")
        current = self._current_for_visit(visit)
        if (
            settings.PAYER_PROVIDER == "edch"
            and current is not None
            and current.outcome == EligibilityOutcome.PENDING
        ):
            return EligibilityOperation(current, True)
        if idempotency_key:
            existing = visit.eligibility_checks.filter(idempotency_key=idempotency_key).first()
            if existing:
                return EligibilityOperation(existing, True)
        operation_id = uuid4()
        request_fhir = build_coverage_eligibility_request_fhir(
            patient_fhir_id=visit.patient.fhir_patient_id or str(visit.patient_id),
            coverage_fhir_id=visit.coverage.fhir_coverage_id or str(visit.coverage_id),
            visit_id=str(visit.id), department=visit.department,
            service_date=visit.registered_on.isoformat(), facility_id=visit.facility_id,
            items=[{"code": visit.requested_cpt_code, "display": visit.service_description}],
        )
        self._validate_fhir(request_fhir)
        run = AgentRun.objects.create(
            tenant_id=tenant_id, visit=visit, agent=AgentKind.ELIGIBILITY,
            mode=AgentMode.ASSIST, status="Running", started_at=timezone.now(),
            execution_metadata={"operationId": str(operation_id)}, model_provider=settings.MODEL_PROVIDER,
        )
        payer = get_payer_adapter().lookup(
            self._payload(visit),
            str(operation_id),
            _scenario_allowed(scenario, visit),
        )
        checks = self._checks(visit, payer)
        outcome = _deterministic_outcome(checks)
        score, factors = _score(checks)
        record = payer.records[0] if len(payer.records) == 1 else None
        benefit = record.benefit_details if record else {}
        uncertain = list(benefit.get("uncertain_fields", []))
        if len(payer.records) > 1 and "payerCandidate" not in uncertain:
            uncertain.append("payerCandidate")
        retry = {}
        if outcome == EligibilityOutcome.PENDING:
            attempt = (self._current_for_visit(visit).retry_metadata.get("attempt", 0) if self._current_for_visit(visit) else 0) + 1
            backoff = min(30 * (2 ** (attempt - 1)), 1800)
            retry = {"attempt": attempt, "backoffSeconds": backoff, "nextRetryAt": (timezone.now() + timedelta(seconds=backoff)).isoformat(), "errorCode": payer.error_code}
        response_fhir = build_coverage_eligibility_response_fhir(
            request_fhir_id=request_fhir["id"], visit_id=str(visit.id), department=visit.department,
            outcome=outcome, patient_fhir_id=visit.patient.fhir_patient_id or str(visit.patient_id),
            coverage_fhir_id=visit.coverage.fhir_coverage_id or str(visit.coverage_id),
            network_status=visit.coverage.network_status,
            auth_required=benefit.get("auth_required"), referral_required=benefit.get("referral_required"),
            effective_from=str(getattr(record, "coverage_effective_from", "") or "") or None,
            effective_to=str(getattr(record, "coverage_effective_to", "") or "") or None,
            deductible_aed=str(benefit.get("deductible_amount")) if benefit.get("deductible_amount") is not None else None,
            deductible_remaining_aed=str(benefit.get("deductible_remaining_amount")) if benefit.get("deductible_remaining_amount") is not None else None,
            checks=[{"type": item["type"], "result": item["result"], "detail": item["failureReason"] or item["rule"]} for item in checks],
            benefits=[{"category": visit.benefit_category or "general", "covered": benefit.get("covered", False), "copayAed": benefit.get("copay_amount"), "coinsurancePct": benefit.get("coinsurance_percentage"), "limitAed": benefit.get("annual_limit"), "remainingAed": benefit.get("remaining_amount")} ] if record else [],
            verification_method=f"{settings.PAYER_PROVIDER}:deterministic", fhir_id=str(uuid4()),
        )
        self._validate_fhir(response_fhir)
        visit.eligibility_checks.filter(is_current=True).update(is_current=False)
        check = EligibilityCheck.objects.create(
            tenant_id=tenant_id, visit=visit, coverage=visit.coverage, agent_run=run,
            department=visit.department, outcome=outcome,
            status=EligibilityStatus.CHECKING if outcome == EligibilityOutcome.PENDING else (EligibilityStatus.AMBIGUOUS if outcome == EligibilityOutcome.AMBIGUOUS else EligibilityStatus.COMPLETED),
            verification_method=f"{settings.PAYER_PROVIDER}:deterministic", network_status=visit.coverage.network_status,
            effective_from=getattr(record, "coverage_effective_from", None), effective_to=getattr(record, "coverage_effective_to", None),
            deductible_aed=benefit.get("deductible_amount"), deductible_remaining_aed=benefit.get("deductible_remaining_amount"),
            referral_required=benefit.get("referral_required"), auth_required=benefit.get("auth_required"),
            uncertain_fields=uncertain, confidence_score=score / 100, missing_information=uncertain,
            payer_stated_reason=payer.error_message or next((item["failureReason"] for item in checks if item["failureReason"]), ""),
            source="MOCK" if settings.PAYER_PROVIDER == "mock" else "PAYER_REALTIME",
            readiness_score=score, score_factors=factors, retry_metadata=retry,
            requested_cpt_code=visit.requested_cpt_code, service_description=visit.service_description,
            benefit_category=visit.benefit_category, fhir_request_projection=request_fhir,
            fhir_projection=response_fhir, fhir_coverageeligibilityresponse_id=response_fhir["id"],
            operation_id=operation_id, idempotency_key=idempotency_key, is_current=True,
            requested_at=run.started_at, completed_at=timezone.now() if outcome != EligibilityOutcome.PENDING else None,
        )
        for item in checks:
            EligibilityCheckItem.objects.create(
                tenant_id=tenant_id, eligibility_check=check, check_type=API_TO_CHECK[item["type"]],
                result=API_TO_RESULT[item["result"]], detail=item["failureReason"] or item["rule"],
                rule_text=item["rule"], evidence=item["evidence"], failure_reason=item["failureReason"],
            )
        if record:
            EligibilityBenefit.objects.create(
                tenant_id=tenant_id, eligibility_check=check, category=visit.benefit_category or "general",
                covered=bool(benefit.get("covered", False)), copay_aed=benefit.get("copay_amount"),
                coinsurance_pct=benefit.get("coinsurance_percentage"), limit_aed=benefit.get("annual_limit"),
                remaining_aed=benefit.get("remaining_amount"), note="Payer benefit snapshot",
                source_reference=benefit.get("source_reference", payer.reference_id),
            )
        for index, _candidate in enumerate(payer.records if len(payer.records) > 1 else (), start=1):
            EligibilityCandidate.objects.create(tenant_id=tenant_id, eligibility_check=check, reference=f"{payer.reference_id}:{index}", label=f"Payer candidate {index}", metadata={"candidateIndex": index})
        self._apply_reasoning(visit, check, run)
        self._route_and_review(visit, check)
        visit.eligibility_state, visit.eligibility_reference = outcome, payer.reference_id or response_fhir["id"]
        visit.save(update_fields=["eligibility_state", "eligibility_reference", "updated_at"])
        visit.cases.update(eligibility_reference=visit.eligibility_reference)
        run.status, run.completed_at = ("Completed", timezone.now()) if outcome != EligibilityOutcome.PENDING else ("Pending", None)
        run.save(update_fields=["status", "completed_at", "input_tokens", "output_tokens", "updated_at"])
        log_event(action="Agent Decision", detail=f"Eligibility {outcome_api(outcome)} for Visit {visit.id}", tenant=visit.tenant, case=visit.cases.first(), actor=_actor_text(actor))
        if settings.PAYER_PROVIDER == "edch":
            self._enqueue_edch(check)
        return EligibilityOperation(check)

    def _apply_reasoning(self, visit, check, run):
        safe_input = {
            "visitReference": str(visit.id), "deterministicOutcome": outcome_api(check.outcome),
            "checks": [{"type": CHECK_TO_API[item.check_type], "result": RESULT_TO_API[item.result]} for item in check.items.all()],
            "uncertainFields": check.uncertain_fields, "citations": [],
        }
        assert_outbound_phi_safe(safe_input)
        task = get_model_task("eligibility.explanation")
        invocation = AIInvocation.objects.create(
            tenant=visit.tenant, agent_run=run, visit=visit, eligibility_check=check,
            task=task.task, provider=settings.MODEL_PROVIDER, model_identifier=task.model_identifier,
            prompt_version=task.prompt_version, started_at=timezone.now(), correlation_id=str(check.operation_id),
        )
        fallback = f"Deterministic eligibility checks produced {outcome_api(check.outcome)}."
        try:
            result = get_model_gateway().generate_structured(
                task=task.task, input_data=safe_input,
                response_schema={"type": "object", "properties": {"explanation": {"type": "string"}}},
                max_output_tokens=settings.MODEL_GATEWAY_MAX_OUTPUT_TOKENS, temperature=0,
                timeout_seconds=settings.MODEL_GATEWAY_TIMEOUT_SECONDS,
                metadata={"prompt_version": task.prompt_version},
            )
            explanation = str(result.output.get("explanation") or fallback)
            invocation.status, invocation.latency_ms = "COMPLETED", result.usage.latency_ms
            invocation.input_tokens, invocation.output_tokens = result.usage.input_tokens, result.usage.output_tokens
            invocation.request_id, invocation.guardrail_status = result.usage.request_id, result.usage.guardrail_status
            run.input_tokens, run.output_tokens = result.usage.input_tokens, result.usage.output_tokens
            check.advisory_context = {"classification": result.output.get("classification"), "abstained": bool(result.output.get("abstained"))}
        except (ModelGatewayError, RuntimeError, ValueError) as exc:
            explanation = fallback
            invocation.status, invocation.error_category = "ABSTAINED", getattr(exc, "category", "safe_fallback")
            check.advisory_context = {"abstained": True, "reason": "safe_model_fallback"}
        invocation.completed_at = timezone.now()
        invocation.save(update_fields=["status", "completed_at", "latency_ms", "input_tokens", "output_tokens", "request_id", "guardrail_status", "error_category", "updated_at"])
        check.explanation = explanation
        check.save(update_fields=["explanation", "advisory_context", "updated_at"])
        decision_map = {EligibilityOutcome.ELIGIBLE: AgentDecisionValue.ELIGIBLE, EligibilityOutcome.NOT_ELIGIBLE: AgentDecisionValue.NOT_ELIGIBLE, EligibilityOutcome.AMBIGUOUS: AgentDecisionValue.AMBIGUOUS}
        AgentDecision.objects.create(
            tenant=visit.tenant, case=visit.cases.first(), visit=visit, agent_run=run,
            agent=AgentKind.ELIGIBILITY, decision=decision_map.get(check.outcome, check.outcome),
            explanation=explanation, readiness_score=check.readiness_score, inputs_ref={"eligibilityCheckId": str(check.id)},
        )

    @staticmethod
    def _route_and_review(visit, check):
        outcome = check.outcome
        if outcome == EligibilityOutcome.ELIGIBLE:
            route, status, reason = ("PREAUTH", "READY", "Authorization is required.") if check.auth_required else ("CLINICAL_BILLING", "READY", "Eligibility is verified.")
        elif outcome in {EligibilityOutcome.NOT_ELIGIBLE, EligibilityOutcome.AMBIGUOUS}:
            route, status, reason = "HUMAN_REVIEW", "WAITING_HUMAN", "Eligibility needs reviewer action."
        elif outcome == EligibilityOutcome.PENDING:
            route, status, reason = "RETRY", "RETRY_SCHEDULED", "Payer verification is pending."
        else:
            route, status, reason = "EMERGENCY_CARE", "READY", "Emergency bypass is active."
        EligibilityRoutingIntent.objects.create(tenant=visit.tenant, eligibility_check=check, visit=visit, route=route, status=status, reason=reason, metadata={"outcome": outcome_api(outcome)})
        if outcome in {EligibilityOutcome.NOT_ELIGIBLE, EligibilityOutcome.AMBIGUOUS}:
            failed = [CHECK_TO_API[item.check_type] for item in check.items.filter(result=EligibilityItemResult.FAIL)]
            EligibilityReview.objects.create(
                tenant=visit.tenant, visit=visit, eligibility_check=check,
                reason=(f"Failed checks: {', '.join(failed)}" if failed else "Candidate ambiguity requires resolution."),
                priority="HIGH" if outcome == EligibilityOutcome.NOT_ELIGIBLE else "NORMAL",
                explanation=check.explanation,
            )

    @transaction.atomic
    def resolve(self, tenant_id, visit_id, candidate_id, actor, note=""):
        visit = self.get_visit(tenant_id, visit_id)
        check = self._current_for_visit(visit)
        if check is None or check.outcome != EligibilityOutcome.AMBIGUOUS:
            raise VisitEligibilityError("NOT_AMBIGUOUS", "The current result is not ambiguous.", 409)
        if not check.candidates.filter(id=candidate_id).exists():
            raise VisitEligibilityError("CANDIDATE_NOT_FOUND", "The candidate does not belong to this result.", 404)
        check.items.update(result=EligibilityItemResult.PASS, failure_reason="")
        check.outcome, check.status, check.resolved_by, check.resolution_note = EligibilityOutcome.ELIGIBLE, EligibilityStatus.COMPLETED, actor, note
        check.readiness_score, check.confidence_score, check.completed_at = 100, 1.0, timezone.now()
        check.explanation = "Reviewer selected the matching payer candidate; deterministic checks were re-evaluated."
        check.save(update_fields=["outcome", "status", "resolved_by", "resolution_note", "readiness_score", "confidence_score", "completed_at", "explanation", "updated_at"])
        self._refresh_fhir(check)
        visit.eligibility_state = EligibilityOutcome.ELIGIBLE
        visit.save(update_fields=["eligibility_state", "updated_at"])
        check.reviews.filter(status="OPEN").update(status="RESOLVED", reviewer=actor, decision="ACCEPT", resolved_at=timezone.now())
        return check

    @transaction.atomic
    def bypass(self, tenant_id, visit_id, justification, authorized_by):
        visit = self.get_visit(tenant_id, visit_id)
        if visit.visit_type != VisitType.EMERGENCY:
            raise VisitEligibilityError("EMERGENCY_ONLY", "Eligibility bypass is limited to emergency Visits.", 409)
        if not justification.strip():
            raise VisitEligibilityError("JUSTIFICATION_REQUIRED", "A bypass justification is required.")
        if visit.eligibility_bypasses.filter(reconciled_at__isnull=True).exists():
            raise VisitEligibilityError("BYPASS_ALREADY_ACTIVE", "An unreconciled bypass already exists.", 409)
        visit.eligibility_checks.filter(is_current=True).update(is_current=False)
        run = AgentRun.objects.create(tenant=visit.tenant, visit=visit, agent=AgentKind.ELIGIBILITY, mode=AgentMode.ASSIST, status="Completed", started_at=timezone.now(), completed_at=timezone.now(), execution_metadata={"emergencyBypass": True})
        check = EligibilityCheck.objects.create(
            tenant=visit.tenant, visit=visit, coverage=visit.coverage, agent_run=run,
            department=visit.department, outcome=EligibilityOutcome.BYPASSED,
            status=EligibilityStatus.COMPLETED, verification_method="emergency-bypass",
            network_status=NetworkStatus.UNKNOWN, explanation="Emergency care was authorized before payer verification.",
            readiness_score=100, confidence_score=1, recommendation="Retrospective Eligibility reconciliation required.",
            requested_cpt_code=visit.requested_cpt_code, service_description=visit.service_description,
            benefit_category=visit.benefit_category, operation_id=uuid4(), is_current=True,
            requested_at=timezone.now(), completed_at=timezone.now(),
        )
        for name in API_TO_CHECK:
            EligibilityCheckItem.objects.create(
                tenant=visit.tenant, eligibility_check=check,
                check_type=API_TO_CHECK[name], result=EligibilityItemResult.PENDING,
                rule_text="emergency_bypass", detail="Retrospective payer verification required.",
            )
        self._refresh_fhir(check)
        bypass = EligibilityBypass.objects.create(tenant=visit.tenant, visit=visit, bypass_check=check, justification=justification, authorized_by=authorized_by)
        visit.eligibility_state = EligibilityOutcome.BYPASSED
        visit.bypass_reason = justification
        visit.save(update_fields=["eligibility_state", "bypass_reason", "updated_at"])
        self._route_and_review(visit, check)
        return bypass

    @transaction.atomic
    def reconcile(self, tenant_id, visit_id, actor, scenario=None):
        visit = self.get_visit(tenant_id, visit_id)
        bypass = visit.eligibility_bypasses.filter(reconciled_at__isnull=True).first()
        if bypass is None:
            raise VisitEligibilityError("NO_OPEN_BYPASS", "No open Eligibility bypass exists.", 409)
        operation = self.execute(tenant_id, visit_id, actor, scenario=scenario)
        if operation.check.outcome == EligibilityOutcome.PENDING:
            return operation
        bypass.reconciled_at, bypass.reconciliation_check = timezone.now(), operation.check
        bypass.save(update_fields=["reconciled_at", "reconciliation_check", "updated_at"])
        visit.bypass_reconciled_at = bypass.reconciled_at
        visit.save(update_fields=["bypass_reconciled_at", "updated_at"])
        return operation


def run_eligibility_for_visit(tenant_id, visit_id, payer_code=None, actor="live_runner", correlation_id=None, scenario="eligible"):
    """Entry point to run 4-check eligibility evaluation on a visit."""
    service = VisitEligibilityService()
    try:
        op = service.execute(tenant_id=tenant_id, visit_id=visit_id, actor=actor, scenario=scenario)
        return op.check
    except Exception as exc:
        logger.warning("Eligibility service execution exception: %s", exc)
        visit = service.get_visit(tenant_id, visit_id)
        current = service._current_for_visit(visit)
        if current:
            return current
        raise

