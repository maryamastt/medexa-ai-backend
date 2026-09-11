/** WP-170 / WP-176 consultation note vocabulary (distinct from WP-29 SOAP sections). */

export const CONSULTATION_NOTE_KIND = 'CONSULTATION' as const;
export const SIGNED_NOTE_STATUS = 'SIGNED' as const;

/** LLD five-section consultation note keys. */
export enum ConsultationNoteSectionKey {
  CHIEF_COMPLAINT = 'CHIEF_COMPLAINT',
  HPI = 'HPI',
  HISTORIES = 'HISTORIES',
  PHYSICAL_EXAMINATION = 'PHYSICAL_EXAMINATION',
  MDM = 'MDM',
}

export const PRIOR_NOTE_SUMMARY_SECTIONS = [
  ConsultationNoteSectionKey.CHIEF_COMPLAINT,
  ConsultationNoteSectionKey.PHYSICAL_EXAMINATION,
  ConsultationNoteSectionKey.MDM,
] as const;
