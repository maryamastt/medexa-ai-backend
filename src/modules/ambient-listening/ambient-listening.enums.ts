/** WP-28 / WP-29 ambient listening enums */

export enum ScribeSessionStatus {
  ACTIVE = 'ACTIVE',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

export enum ScribeSessionType {
  OUTPATIENT = 'OUTPATIENT',
  INPATIENT = 'INPATIENT',
}

/** WP-28 capture locales (API spec: en | ar). */
export enum ScribeLocale {
  EN = 'en',
  AR = 'ar',
}

/** NoteSection.section values for SOAP (WP-29) */
export enum SoapNoteSection {
  SUBJECTIVE = 'SUBJECTIVE',
  OBJECTIVE = 'OBJECTIVE',
  ASSESSMENT = 'ASSESSMENT',
  PLAN = 'PLAN',
}

export enum ConsultationNoteStatus {
  DRAFT = 'DRAFT',
  SIGNED = 'SIGNED',
}
