/** WP-175 — canonical documentation query reasons (ticket vocabulary). */
export const DOCUMENTATION_QUERY_REASONS = [
  'MissingMDM',
  'UnsupportedLevel',
  'MissingTimeSpan',
  'DiagnosisMismatch',
  'MissingLaterality',
  'Other',
] as const;

export type DocumentationQueryReason = (typeof DOCUMENTATION_QUERY_REASONS)[number];

export function isDocumentationQueryReason(value: string): value is DocumentationQueryReason {
  return (DOCUMENTATION_QUERY_REASONS as readonly string[]).includes(value);
}

/** WP-175 — addendum consultation note kind (distinct legal record). */
export const ADDENDUM_NOTE_KIND = 'ADDENDUM' as const;

/** Single-section clarification narrative for addenda (not WP-170 five-section structure). */
export const ADDENDUM_SECTION = 'Clarification' as const;

/** Addendum submitted as clinician response — independent WP-171 signature not required in WP-175. */
export const ADDENDUM_NOTE_STATUS = 'SUBMITTED' as const;

export const WP175_AUDIT_ACTION = {
  RAISED: 'DOCUMENTATION_QUERY_RAISED',
  ANSWERED: 'DOCUMENTATION_QUERY_ANSWERED',
  CLOSED: 'DOCUMENTATION_QUERY_CLOSED',
} as const;

export const DOCUMENTATION_QUERY_NOTIFICATION_KIND = 'documentation-query' as const;
