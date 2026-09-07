/** WP-170 — canonical legal consultation note section identifiers. */
export enum LegalNoteSection {
  ChiefComplaint = 'CHIEF_COMPLAINT',
  HPI = 'HPI',
  Histories = 'HISTORIES',
  PhysicalExamination = 'PHYSICAL_EXAMINATION',
  MDM = 'MDM',
}

export const LEGAL_NOTE_SECTIONS: readonly LegalNoteSection[] = [
  LegalNoteSection.ChiefComplaint,
  LegalNoteSection.HPI,
  LegalNoteSection.Histories,
  LegalNoteSection.PhysicalExamination,
  LegalNoteSection.MDM,
] as const;

export const LEGAL_NOTE_KIND = 'CONSULTATION' as const;
export const SOAP_NOTE_KIND = 'SOAP' as const;
/** WP-175 — clinician clarification linked to a signed parent note. */
export const ADDENDUM_NOTE_KIND = 'ADDENDUM' as const;

export const ConsultationNoteDraftStatus = {
  DRAFT: 'DRAFT',
} as const;

export function isLegalNoteSection(value: string): value is LegalNoteSection {
  return (LEGAL_NOTE_SECTIONS as readonly string[]).includes(value);
}

/** WP-171 — Case billing axis at legal signature boundary. */
export const CaseBillingStatus = {
  NOT_STARTED: 'NOT_STARTED',
  SERVICE_DELIVERED: 'ServiceDelivered',
  CLAIM_READY: 'ClaimReady',
} as const;

/** WP-171 — downstream eligibility workflow step (Case.workflowStep). */
export const CaseWorkflowStep = {
  READY_FOR_ELIGIBILITY: 'READY_FOR_ELIGIBILITY',
} as const;

/**
 * Case.status (Prisma CaseStatus enum) remains the adjudication axis (Pending/Approved/...).
 * READY_FOR_ELIGIBILITY is represented on Case.workflowStep, consistent with demo/bootstrap
 * patterns that set workflowStep for pipeline position while status tracks review outcome.
 */

export const WP171_AUDIT_ACTION = 'CONSULTATION_NOTE_SIGNED' as const;
