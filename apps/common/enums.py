"""
Canonical enums from finalDatabaseStruct.txt §3.5 (and inline table defs).
Stored as CharField choices — Postgres ENUM types can be added later via migration.
"""
from django.db import models


class TenantStatus(models.TextChoices):
    ACTIVE = "Active", "Active"
    SUSPENDED = "Suspended", "Suspended"
    DEACTIVATED = "Deactivated", "Deactivated"


class UserStatus(models.TextChoices):
    ACTIVE = "Active", "Active"
    DEACTIVATED = "Deactivated", "Deactivated"


class AuthEvent(models.TextChoices):
    LOGIN_SUCCESS = "LoginSuccess", "LoginSuccess"
    LOGIN_FAILURE = "LoginFailure", "LoginFailure"
    LOGOUT = "Logout", "Logout"
    MFA_CHALLENGE = "MfaChallenge", "MfaChallenge"
    PASSWORD_RESET = "PasswordReset", "PasswordReset"
    ACCOUNT_LOCKED = "AccountLocked", "AccountLocked"


class Gender(models.TextChoices):
    MALE = "Male", "Male"
    FEMALE = "Female", "Female"
    OTHER = "Other", "Other"
    UNKNOWN = "Unknown", "Unknown"


class PatientSource(models.TextChoices):
    SCRIBE = "Scribe", "Scribe"
    HIS = "HIS", "HIS"
    MANUAL = "Manual", "Manual"


class NetworkStatus(models.TextChoices):
    IN_NETWORK = "In-network", "In-network"
    OUT_OF_NETWORK = "Out-of-network", "Out-of-network"
    UNKNOWN = "Unknown", "Unknown"


class CoverageStatus(models.TextChoices):
    ACTIVE = "Active", "Active"
    INACTIVE = "Inactive", "Inactive"
    LAPSED = "Lapsed", "Lapsed"
    UNKNOWN = "Unknown", "Unknown"


class EncounterType(models.TextChoices):
    OUTPATIENT = "Outpatient", "Outpatient"
    INPATIENT = "Inpatient", "Inpatient"
    EMERGENCY = "Emergency", "Emergency"
    DAY_CASE = "DayCase", "DayCase"


class DiagnosisType(models.TextChoices):
    PRINCIPAL = "Principal", "Principal"
    SECONDARY = "Secondary", "Secondary"


class ActivityCodeSystem(models.TextChoices):
    CPT = "CPT", "CPT"
    DHA_SERVICE = "DHA-service", "DHA-service"


class DocumentState(models.TextChoices):
    PROVIDED = "Provided", "Provided"
    MISSING = "Missing", "Missing"
    REQUESTED = "Requested", "Requested"
    UNAVAILABLE = "Unavailable", "Unavailable"


class WorkflowStep(models.TextChoices):
    ELIGIBILITY = "Eligibility", "Eligibility"
    PRE_AUTHORIZATION = "Pre-Authorization", "Pre-Authorization"


class RiskLevel(models.TextChoices):
    LOW = "Low", "Low"
    MEDIUM = "Medium", "Medium"
    HIGH = "High", "High"


class AgentDecisionValue(models.TextChoices):
    ELIGIBLE = "Eligible", "Eligible"
    NOT_ELIGIBLE = "Not Eligible", "Not Eligible"
    AMBIGUOUS = "Ambiguous", "Ambiguous"
    APPROVE = "Approve", "Approve"
    DENY = "Deny", "Deny"
    PARTIAL = "Partial", "Partial"


class ReviewStatus(models.TextChoices):
    NOT_REQUIRED = "NotRequired", "NotRequired"
    PENDING = "Pending", "Pending"
    ACCEPTED = "Accepted", "Accepted"
    CHANGED = "Changed", "Changed"
    ESCALATED = "Escalated", "Escalated"


class SubmissionStatus(models.TextChoices):
    NOT_READY = "NotReady", "NotReady"
    READY = "Ready", "Ready"
    SUBMITTED = "Submitted", "Submitted"
    ACKNOWLEDGED = "Acknowledged", "Acknowledged"
    REJECTED = "Rejected", "Rejected"


class DecisionStatus(models.TextChoices):
    PENDING = "Pending", "Pending"
    APPROVED = "Approved", "Approved"
    PARTIALLY_APPROVED = "PartiallyApproved", "PartiallyApproved"
    DENIED = "Denied", "Denied"
    MORE_INFORMATION_REQUIRED = "MoreInformationRequired", "MoreInformationRequired"


class BillingStatus(models.TextChoices):
    NOT_STARTED = "NotStarted", "NotStarted"
    SERVICE_DELIVERED = "ServiceDelivered", "ServiceDelivered"
    CODING = "Coding", "Coding"
    CLAIM_READY = "ClaimReady", "ClaimReady"
    SUBMITTED = "Submitted", "Submitted"
    ACKNOWLEDGED = "Acknowledged", "Acknowledged"
    ADJUDICATED = "Adjudicated", "Adjudicated"


class PaymentStatus(models.TextChoices):
    NOT_DUE = "NotDue", "NotDue"
    PENDING = "Pending", "Pending"
    PAID = "Paid", "Paid"
    PARTIALLY_PAID = "PartiallyPaid", "PartiallyPaid"
    DENIED = "Denied", "Denied"
    RECONCILED = "Reconciled", "Reconciled"


class CaseStatus(models.TextChoices):
    PENDING = "Pending", "Pending"
    APPROVED = "Approved", "Approved"
    OVERRIDDEN = "Overridden", "Overridden"
    ESCALATED = "Escalated", "Escalated"


class CaseStatusField(models.TextChoices):
    REVIEW_STATUS = "review_status", "review_status"
    SUBMISSION_STATUS = "submission_status", "submission_status"
    DECISION_STATUS = "decision_status", "decision_status"
    BILLING_STATUS = "billing_status", "billing_status"
    PAYMENT_STATUS = "payment_status", "payment_status"
    WORKFLOW_STEP = "workflow_step", "workflow_step"


class EligibilityStatus(models.TextChoices):
    DRAFT = "Draft", "Draft"
    CHECKING = "Checking", "Checking"
    COMPLETED = "Completed", "Completed"
    AMBIGUOUS = "Ambiguous", "Ambiguous"
    FAILED = "Failed", "Failed"


class EligibilityCheckType(models.TextChoices):
    MEMBERSHIP = "membership", "membership"
    COVERAGE_VALIDITY = "coverage_validity", "coverage_validity"
    DEMOGRAPHIC_MATCH = "demographic_match", "demographic_match"
    PROCEDURE_COVERAGE = "procedure_coverage", "procedure_coverage"


class EligibilityItemResult(models.TextChoices):
    PASS = "Pass", "Pass"
    FAIL = "Fail", "Fail"
    AMBIGUOUS = "Ambiguous", "Ambiguous"
    PENDING = "Pending", "Pending"


class AuthRequirement(models.TextChoices):
    REQUIRED = "Required", "Required"
    NOT_REQUIRED = "NotRequired", "NotRequired"
    CONDITIONAL = "Conditional", "Conditional"
    UNABLE_TO_DETERMINE = "UnableToDetermine", "UnableToDetermine"
    MANUAL_VERIFICATION = "ManualVerification", "ManualVerification"


class PriorAuthRequirement(models.TextChoices):
    """
    prior_auth_policy.requirement — LLD §3.3.6. Deliberately a separate,
    narrower 4-value enum from AuthRequirement (5 values): this table is the
    GLOBAL, static payer x service policy lookup (WP-62's reference data),
    and a static policy row is never itself "ManualVerification" — that's a
    per-case runtime outcome the Pre-Auth agent reaches when a *specific*
    request can't be resolved (missing docs, ambiguous context, etc.), not a
    value anyone would pre-populate a policy table with. Collapsing the two
    enums into one (as a prior pass here did) let a policy row silently claim
    an outcome the table was never meant to hold — kept apart instead.
    """

    REQUIRED = "Required", "Required"
    CONDITIONAL = "Conditional", "Conditional"
    NOT_REQUIRED = "NotRequired", "NotRequired"
    UNABLE_TO_DETERMINE = "UnableToDetermine", "UnableToDetermine"


class ClaimSubmissionStatus(models.TextChoices):
    SCRUBBING = "Scrubbing", "Scrubbing"
    SUBMITTED = "Submitted", "Submitted"
    ACKNOWLEDGED = "Acknowledged", "Acknowledged"
    REJECTED = "Rejected", "Rejected"


class EclaimTransactionType(models.TextChoices):
    """LLD §3.3.7 + §3.9.3 — all six eClaimLink transactions."""

    CLAIM_SUBMISSION = "Claim.Submission", "Claim.Submission"
    PRIOR_REQUEST = "Prior.Request", "Prior.Request"
    REMITTANCE_ADVICE = "Remittance.Advice", "Remittance.Advice"
    PERSON_REGISTER = "Person.Register", "Person.Register"
    ELECTRONIC_REFERRAL = "Electronic.Referral", "Electronic.Referral"
    ERX_REQUEST = "eRx.Request", "eRx.Request"


class ResubmissionType(models.TextChoices):
    """LLD §3.9.3 Resubmission.Type (correction | internal complaint)."""

    CORRECTION = "Correction", "Correction"
    INTERNAL_COMPLAINT = "InternalComplaint", "InternalComplaint"


class ScrubSeverity(models.TextChoices):
    BLOCKER = "Blocker", "Blocker"
    WARNING = "Warning", "Warning"


class ResubmissionStatus(models.TextChoices):
    SUBMITTED = "Submitted", "Submitted"
    ACKNOWLEDGED = "Acknowledged", "Acknowledged"
    REJECTED = "Rejected", "Rejected"


class PreAuthDecision(models.TextChoices):
    APPROVE = "Approve", "Approve"
    DENY = "Deny", "Deny"
    PARTIAL = "Partial", "Partial"


class ReconStatus(models.TextChoices):
    MATCHED = "Matched", "Matched"
    UNDERPAID = "Underpaid", "Underpaid"
    SHORT_PAID = "Short-paid", "Short-paid"
    UNMATCHED = "Unmatched", "Unmatched"


class RemitLineStatus(models.TextChoices):
    MATCHED = "Matched", "Matched"
    UNDERPAID = "Underpaid", "Underpaid"
    SHORT_PAID = "Short-paid", "Short-paid"
    UNMATCHED = "Unmatched", "Unmatched"


class ParseStatus(models.TextChoices):
    """remittance.parse_status — WP-79 ingest quality (reconciliation agent design)."""

    PARSED = "Parsed", "Parsed"
    QUARANTINED = "Quarantined", "Quarantined"
    FAILED = "Failed", "Failed"


class InvestigationStatus(models.TextChoices):
    """reconciliation.investigation_status — WP-86 finalize gate."""

    NONE = "None", "None"
    OPEN = "Open", "Open"
    RESOLVED = "Resolved", "Resolved"


class VarianceStatus(models.TextChoices):
    """variance.status — WP-84 disputed-variance lifecycle."""

    INVESTIGATING = "Investigating", "Investigating"
    RECOVERED = "Recovered", "Recovered"
    WRITTEN_OFF = "WrittenOff", "WrittenOff"


class VarianceReasonCode(models.TextChoices):
    """variance.reason_code — WP-84/85 (contractual write-offs never appeal-route)."""

    CONTRACTUAL_WRITE_OFF = "ContractualWriteOff", "ContractualWriteOff"
    GENUINE_UNDERPAYMENT = "GenuineUnderpayment", "GenuineUnderpayment"
    PAYER_ERROR = "PayerError", "PayerError"


class ReconExceptionKind(models.TextChoices):
    """recon_exception.kind — WP-86 unmatched-line investigation worklist."""

    MISSING_REMIT_LINE = "MissingRemitLine", "MissingRemitLine"
    EXTRA_REMIT_LINE = "ExtraRemitLine", "ExtraRemitLine"
    AMBIGUOUS_MATCH = "AmbiguousMatch", "AmbiguousMatch"
    PARSE_FAILURE = "ParseFailure", "ParseFailure"


class ReconExceptionStatus(models.TextChoices):
    OPEN = "Open", "Open"
    RESOLVED = "Resolved", "Resolved"
    DISCARDED = "Discarded", "Discarded"


class ReconExceptionResolution(models.TextChoices):
    """How a WP-86 exception was closed, per Jira DoD wording."""

    CORRELATED = "Correlated", "Correlated"
    UNPAID_ACTIVITY = "UnpaidActivity", "UnpaidActivity"
    DATA_DISCREPANCY = "DataDiscrepancy", "DataDiscrepancy"


class AppealStatus(models.TextChoices):
    DRAFT = "Draft", "Draft"
    SUBMITTED = "Submitted", "Submitted"
    WON = "Won", "Won"
    LOST = "Lost", "Lost"
    PENDING = "Pending", "Pending"


class DenialCategory(models.TextChoices):
    AUTHORIZATION = "Authorization", "Authorization"
    CODING = "Coding", "Coding"
    MEDICAL_NECESSITY = "Medical necessity", "Medical necessity"
    DOCUMENTATION = "Documentation", "Documentation"
    BENEFIT_LIMIT = "Benefit limit", "Benefit limit"
    EMERGENCY = "Emergency", "Emergency"
    DRG_CODING = "DRG coding", "DRG coding"


class AppealAuthor(models.TextChoices):
    AGENT = "agent", "agent"
    HUMAN = "human", "human"


class ComplaintCategory(models.TextChoices):
    DENIAL_OF_COVERAGE = "Denial of coverage", "Denial of coverage"
    REJECTION_OF_CLAIM = "Rejection of claim", "Rejection of claim"
    DOCUMENTATION_ACCURACY = "Documentation accuracy", "Documentation accuracy"
    DELAY_IN_PROCESS = "Delay in process", "Delay in process"
    ADMINISTRATIVE = "Administrative or operational", "Administrative or operational"
    PRODUCT_DISSATISFACTION = "Product dissatisfaction", "Product dissatisfaction"
    POLICY_TERMS_CHANGE = "Policy terms change", "Policy terms change"
    STAFF_SERVICE = "Staff service", "Staff service"


class ComplaintStatus(models.TextChoices):
    LOGGED = "Logged", "Logged"
    UNDER_REVIEW = "Under review", "Under review"
    DETERMINED = "Determined", "Determined"
    ESCALATED_TO_GRIEVANCE = "Escalated to grievance", "Escalated to grievance"
    INADMISSIBLE = "Inadmissible", "Inadmissible"


class ComplaintIntakeSource(models.TextChoices):
    MANUAL = "Manual", "Manual"
    DHIC = "DHIC", "DHIC"


class RecoveryReason(models.TextChoices):
    ON_SITE_AUDIT = "On-site audit", "On-site audit"
    FRAUD = "Fraud", "Fraud"
    WASTE = "Waste", "Waste"
    ABUSE = "Abuse", "Abuse"
    VOLUNTARY_SELF_REPORT = "Voluntary self-report", "Voluntary self-report"
    CODING_ERROR = "Coding error", "Coding error"
    COURT_RULING = "Court ruling", "Court ruling"
    DUPLICATE_BILLING = "Duplicate billing", "Duplicate billing"
    OVERBILLING = "Overbilling", "Overbilling"
    SUBROGATION = "Subrogation", "Subrogation"


class SubrogationTarget(models.TextChoices):
    MOTOR_POLICY = "Motor policy", "Motor policy"
    WORKMENS_COMP = "Workmen's compensation", "Workmen's compensation"
    THIRD_PARTY = "Third-party liability", "Third-party liability"


class RecoveryStatus(models.TextChoices):
    FLAGGED = "Flagged", "Flagged"
    UNDER_AUDIT = "Under audit", "Under audit"
    RECOVERY_DEMANDED = "Recovery demanded", "Recovery demanded"
    RECOVERED = "Recovered", "Recovered"
    DISPUTED = "Disputed", "Disputed"
    CLOSED = "Closed", "Closed"


class HicalStatus(models.TextChoices):
    DRAFT = "Draft", "Draft"
    SUBMITTED = "Submitted", "Submitted"
    ACKNOWLEDGED = "Acknowledged", "Acknowledged"
    CLOSED = "Closed", "Closed"


class RuleSource(models.TextChoices):
    """
    rule.source — LLD §3.3.10 (p.41-42). The PHYSICAL enum on the `rule`
    table itself has only two values: a row is either authored directly
    (Medexa) or minted by WP-106's divergence-resolution pipeline
    (Learned, with `added_from` naming the source divergence). Regulatory
    and Inpatient are NOT values of this field — they are the separate
    `regulatory_rule` / `admission_rule` tables (LLD pp.43-44), each with
    their own shape. Do not add them back here; that conflates the LLD's
    "four sources" narrative (a conceptual grouping across four tables)
    with this one table's actual two-value column.
    """

    MEDEXA = "Medexa", "Medexa"
    LEARNED = "Learned", "Learned"


class CitationSource(models.TextChoices):
    """
    RuleCitation.source — API Spec §4.8/§5.10 (pp.26-27, 73). This is the
    API-facing enum attached to a fired-rule citation, distinct from
    RuleSource above: a citation can point at any of the four rule-holding
    tables (rule via Medexa/Learned, regulatory_rule, admission_rule) plus
    the BRVR register, so it needs all five values even though no single
    table's own `source`/type column does.
    """

    MEDEXA = "MEDEXA", "MEDEXA"
    REGULATORY = "REGULATORY", "REGULATORY"
    INPATIENT = "INPATIENT", "INPATIENT"
    LEARNED = "LEARNED", "LEARNED"
    BRVR = "BRVR", "BRVR"


class RuleLayer(models.TextChoices):
    """authorization_request rule-layer citation — WP-63/64/65."""

    MEDEXA_BUSINESS = "MedexaBusiness", "MedexaBusiness"
    REGULATORY = "Regulatory", "Regulatory"
    LEARNED = "Learned", "Learned"


class RuleLayerOutcome(models.TextChoices):
    """RuleVersion.outcome / RuleCitation.outcome — API Spec §4.8/§5.10."""

    PASS = "Pass", "Pass"
    FAIL = "Fail", "Fail"
    WARNING = "Warning", "Warning"


class RuleStatus(models.TextChoices):
    """rule.status / admission_rule.status — LLD §3.3.10, §3.5."""

    ACTIVE = "Active", "Active"
    UNDER_REVIEW = "Under review", "Under review"
    RETIRED = "Retired", "Retired"


class ResolutionCategoryId(models.TextChoices):
    """
    The 8 fixed resolution_category.key values — LLD §3.3.10/§3.3.11
    (pp.44-45), WP-66/WP-106. NOT used as a model field's `choices=`:
    the LLD is explicit that this is "modelled as a lookup table (not an
    ENUM) because rows carry the rules_engine_change flag" — see the
    ResolutionCategory model + its seed migration. This class exists only
    so Python code (e.g. learned.py's WP-106 promotion check) can refer
    to the two rule-engine-changing keys by name instead of by bare
    string, without duplicating the lookup table as a second source of
    truth.
    """

    AGENT_GAP = "agent-gap", "Agent gap"
    NEW_PAYER_RULE = "new-payer-rule", "New payer rule"
    PROVIDER_WORKFLOW_ISSUE = "provider-workflow-issue", "Provider workflow issue"
    CODING_DATA_ISSUE = "coding-data-issue", "Coding data issue"
    MISSING_DOCUMENT_ISSUE = "missing-document-issue", "Missing document issue"
    HUMAN_REVIEWER_CORRECTION = "human-reviewer-correction", "Human reviewer correction"
    PAYER_CLEARINGHOUSE_AMBIGUITY = (
        "payer-clearinghouse-ambiguity",
        "Payer/clearinghouse ambiguity",
    )
    NO_ACTION_REQUIRED = "no-action-required", "No action required"

    @classmethod
    def rules_engine_change_keys(cls) -> frozenset[str]:
        """The only two categories WP-106 allows to mint a new Rule row."""
        return frozenset({cls.AGENT_GAP.value, cls.NEW_PAYER_RULE.value})


class DivergenceStatus(models.TextChoices):
    OPEN = "Open", "Open"
    RESOLVED = "Resolved", "Resolved"


class AgentMode(models.TextChoices):
    SHADOW = "Shadow", "Shadow"
    ASSIST = "Assist", "Assist"
    AUTONOMOUS = "Autonomous", "Autonomous"


class AgentKind(models.TextChoices):
    ELIGIBILITY = "eligibility", "eligibility"
    PREAUTH = "preauth", "preauth"
    SUBMISSION = "submission", "submission"
    RECONCILIATION = "reconciliation", "reconciliation"
    APPEAL = "appeal", "appeal"


class ModelId(models.TextChoices):
    CLAUDE_HAIKU = "claude-haiku", "claude-haiku"
    CLAUDE_SONNET = "claude-sonnet", "claude-sonnet"


class RagSource(models.TextChoices):
    RULE = "rule", "rule"
    REGULATORY = "regulatory", "regulatory"
    DENIAL_CODE = "denial_code", "denial_code"
    SIMILAR_CASE = "similar_case", "similar_case"


class AuditAction(models.TextChoices):
    AGENT_DECISION = "Agent Decision", "Agent Decision"
    APPROVE = "Approve", "Approve"
    OVERRIDE = "Override", "Override"
    ESCALATE = "Escalate", "Escalate"
    DIVERGENCE_RESOLUTION = "Divergence Resolution", "Divergence Resolution"
    USER_CREATED = "User Created", "User Created"
    USER_DEACTIVATED = "User Deactivated", "User Deactivated"
    LOGIN = "Login", "Login"
    PAYMENT_POSTED = "Payment Posted", "Payment Posted"
    VARIANCE_FLAGGED = "Variance Flagged", "Variance Flagged"
    VARIANCE_RESOLVED = "Variance Resolved", "Variance Resolved"
    RECON_EXCEPTION_OPENED = "Recon Exception Opened", "Recon Exception Opened"
    RECON_EXCEPTION_RESOLVED = "Recon Exception Resolved", "Recon Exception Resolved"
    RESUBMISSION = "Resubmission", "Resubmission"
    # Group H (WP-71...78) — every state-changing agent/human action gets its
    # own AuditEvent action (not an automatic pair with Provenance; see
    # apps/claim_submission/README.md "AuditEvent vs Provenance" note).
    CLAIM_ASSEMBLED = "Claim Assembled", "Claim Assembled"
    CLAIM_SCRUB_BLOCKED = "Claim Scrub Blocked", "Claim Scrub Blocked"
    CLAIM_SCRUB_PASSED = "Claim Scrub Passed", "Claim Scrub Passed"
    CLAIM_SIGNED = "Claim Signed", "Claim Signed"
    CLAIM_SUBMITTED = "Claim Submitted", "Claim Submitted"
    CLAIM_ACKNOWLEDGED = "Claim Acknowledged", "Claim Acknowledged"
    CLAIM_REJECTED = "Claim Rejected", "Claim Rejected"
    # Generic "an INVALID_STATE_TRANSITION/DOMAIN_RULE_VIOLATION blocker
    # stopped this step" event, distinct from CLAIM_SCRUB_BLOCKED (a real
    # BRVR scrub finding). Introduced at WP-76 to avoid mislabeling a
    # non-scrub blocker as a scrub one; WP-71/75's own pre-existing use of
    # CLAIM_SCRUB_BLOCKED for their own non-scrub state-transition guards is
    # a documented, not-yet-fixed inconsistency (MOCK-DATA-LEDGER.md).
    CLAIM_ASSEMBLY_BLOCKED = "Claim Assembly Blocked", "Claim Assembly Blocked"
    RULE_CREATED = "Rule Created", "Rule Created"
    RULE_UPDATED = "Rule Updated", "Rule Updated"
    RULE_DELETED = "Rule Deleted", "Rule Deleted"


class NotificationKind(models.TextChoices):
    SLA = "sla", "sla"
    DIVERGENCE = "divergence", "divergence"
    APPROVAL = "approval", "approval"
    SYSTEM = "system", "system"


class LearningKind(models.TextChoices):
    RULE = "rule", "rule"
    ACCURACY = "accuracy", "accuracy"
    GRADUATION = "graduation", "graduation"
    DENIAL = "denial", "denial"
    DIVERGENCE = "divergence", "divergence"


class PayerType(models.TextChoices):
    INSURANCE = "Insurance", "Insurance"
    GOVERNMENT = "Government", "Government"
    SELF_PAY = "SelfPay", "SelfPay"


class PayerInsightKind(models.TextChoices):
    REQUIREMENT = "requirement", "requirement"
    TIMING = "timing", "timing"
    GOTCHA = "gotcha", "gotcha"
    COVERAGE = "coverage", "coverage"


class StayStatus(models.TextChoices):
    PENDING_ADMISSION_AUTH = "PendingAdmissionAuth", "PendingAdmissionAuth"
    ADMITTED = "Admitted", "Admitted"
    CONCURRENT_REVIEW_DUE = "ConcurrentReviewDue", "ConcurrentReviewDue"
    DISCHARGE_PENDING = "DischargePending", "DischargePending"
    DISCHARGED_CODING = "DischargedCoding", "DischargedCoding"
    SUBMITTED = "Submitted", "Submitted"
    SETTLED = "Settled", "Settled"
    OVERRIDDEN = "Overridden", "Overridden"
    ESCALATED = "Escalated", "Escalated"


class AdmissionType(models.TextChoices):
    ELECTIVE = "Elective", "Elective"
    EMERGENCY = "Emergency", "Emergency"
    MATERNITY = "Maternity", "Maternity"
    DAY_CASE = "Day-case", "Day-case"


class WardType(models.TextChoices):
    GENERAL = "General", "General"
    SEMI_PRIVATE = "Semi-private", "Semi-private"
    PRIVATE = "Private", "Private"
    ICU = "ICU", "ICU"
    NICU = "NICU", "NICU"
    CCU = "CCU", "CCU"
    ISOLATION = "Isolation", "Isolation"


class StayDecision(models.TextChoices):
    APPROVE = "Approve", "Approve"
    DENY = "Deny", "Deny"
    PARTIAL = "Partial", "Partial"


class ReviewPreparationStatus(models.TextChoices):
    DRAFT = "Draft", "Draft"
    MISSING_INFORMATION = "MissingInformation", "MissingInformation"
    READY_FOR_REVIEW = "ReadyForReview", "ReadyForReview"
    REVIEWED = "Reviewed", "Reviewed"


class ConcurrentReviewStatus(models.TextChoices):
    DUE = "Due", "Due"
    SUBMITTED = "Submitted", "Submitted"
    APPROVED = "Approved", "Approved"
    DENIED = "Denied", "Denied"
    OVERDUE = "Overdue", "Overdue"


class DischargeDisposition(models.TextChoices):
    HOME = "Home", "Home"
    TRANSFERRED = "Transferred", "Transferred"
    AMA = "AMA", "AMA"
    DECEASED = "Deceased", "Deceased"
    REHAB_SNF = "Rehab/SNF", "Rehab/SNF"


class DocKind(models.TextChoices):
    EXCEL = "excel", "excel"
    XML = "xml", "xml"
    PDF = "pdf", "pdf"
    IMAGE = "image", "image"
    TEXT = "text", "text"


class VisitType(models.TextChoices):
    SCHEDULED = "Scheduled", "Scheduled"
    WALK_IN = "WalkIn", "WalkIn"
    EMERGENCY = "Emergency", "Emergency"
    REFERRAL = "Referral", "Referral"


class EligibilityOutcome(models.TextChoices):
    ELIGIBLE = "Eligible", "Eligible"
    NOT_ELIGIBLE = "NotEligible", "NotEligible"
    AMBIGUOUS = "Ambiguous", "Ambiguous"
    PENDING = "Pending", "Pending"
    BYPASSED = "Bypassed", "Bypassed"


class NoteKind(models.TextChoices):
    CONSULTATION = "Consultation", "Consultation"
    ADDENDUM = "Addendum", "Addendum"
    DISCHARGE_SUMMARY = "DischargeSummary", "DischargeSummary"


class NoteStatus(models.TextChoices):
    DRAFT = "Draft", "Draft"
    SIGNED = "Signed", "Signed"


class NoteSectionKind(models.TextChoices):
    CHIEF_COMPLAINT = "ChiefComplaint", "ChiefComplaint"
    HPI = "HPI", "HPI"
    HISTORIES = "Histories", "Histories"
    PHYSICAL_EXAMINATION = "PhysicalExamination", "PhysicalExamination"
    MDM = "MDM", "MDM"


class OrderReleaseState(models.TextChoices):
    BLOCKED = "Blocked", "Blocked"
    RELEASED = "Released", "Released"
    DECLINED = "Declined", "Declined"
    PATIENT_ACCEPTED = "PatientAccepted", "PatientAccepted"


class PatientDecision(models.TextChoices):
    PROCEED_SELF_PAY = "ProceedSelfPay", "ProceedSelfPay"
    DECLINE = "Decline", "Decline"
    DEFERRED = "Deferred", "Deferred"


class QueryReason(models.TextChoices):
    MISSING_MDM = "MissingMDM", "MissingMDM"
    UNSUPPORTED_LEVEL = "UnsupportedLevel", "UnsupportedLevel"
    MISSING_TIME_SPAN = "MissingTimeSpan", "MissingTimeSpan"
    DIAGNOSIS_MISMATCH = "DiagnosisMismatch", "DiagnosisMismatch"
    MISSING_LATERALITY = "MissingLaterality", "MissingLaterality"
    OTHER = "Other", "Other"


class QueryStatus(models.TextChoices):
    OPEN = "Open", "Open"
    ANSWERED = "Answered", "Answered"
    CLOSED = "Closed", "Closed"


class RegulatoryCategory(models.TextChoices):
    GRIEVANCE = "grievance", "grievance"
    COMPLAINT = "complaint", "complaint"
    RECOVERY = "recovery", "recovery"
    EMERGENCY_CLAIM = "emergency-claim", "emergency-claim"
    CLAIMS_PROCEDURE = "claims-procedure", "claims-procedure"


class RegulatoryAuthority(models.TextChoices):
    DHA = "DHA", "DHA"
    DHIC = "DHIC", "DHIC"


class DenialFamily(models.TextChoices):
    AUTH = "AUTH", "AUTH"
    MNEC = "MNEC", "MNEC"
    CODE = "CODE", "CODE"
    DUPL = "DUPL", "DUPL"
    ELIG = "ELIG", "ELIG"
    BENX = "BENX", "BENX"
    PRCE = "PRCE", "PRCE"
    TIME = "TIME", "TIME"
    DRG = "DRG", "DRG"
    NCOV = "NCOV", "NCOV"
    COPY = "COPY", "COPY"
    CLAI = "CLAI", "CLAI"
    BSMA = "BSMA", "BSMA"
    SURC = "SURC", "SURC"
    WRNG = "WRNG", "WRNG"


class OutcomeStatus(models.TextChoices):
    SUBMITTED = "Submitted", "Submitted"
    ACKNOWLEDGED = "Acknowledged", "Acknowledged"
    REJECTED = "Rejected", "Rejected"
    PROCESSING = "Processing", "Processing"
    DECIDED = "Decided", "Decided"
