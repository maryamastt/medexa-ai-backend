/**
 * Pure clinical facts bag for MN conditions (WP-63–65 / Daman MN guidelines).
 * Imperative shell loads Prisma rows; this function normalizes into a flat map
 * the Group K condition evaluator can read (dotted paths).
 */

import { sanitizePromptInput } from './prompt-sanitizer';

export interface ClinicalFactsInput {
  procedureCode: string;
  encounterClass?: string | null;
  payer?: string | null;
  planType?: string | null;
  facilityId?: string | null;
  ageYears?: number | null;
  diagnosisCodes?: string[];
  /** Observation key→value from ActivityObservation / NoteSection.structured. */
  observations?: Record<string, unknown>;
  noteStructured?: Record<string, unknown>;
  eligibilityFacts?: Record<string, unknown>;
}

export function buildClinicalFacts(
  input: ClinicalFactsInput,
): Record<string, unknown> {
  const obs = sanitizeStructuredRecord(input.observations ?? {});
  const note = sanitizeStructuredRecord(input.noteStructured ?? {});
  const clinical = {
    ...(typeof note.clinical === 'object' && note.clinical
      ? (note.clinical as Record<string, unknown>)
      : {}),
    ...flattenPrefixed(obs, ''),
  };

  // Promote common MN keys from note root if present
  for (const key of [
    'meniscus_tear_documented',
    'mri_meniscus_tear',
    'ct_meniscus_when_mri_contraindicated',
    'severe_arthritis',
    'unexplained_abdominal_pain',
    'immediate_surgery_justified',
    'conservative_care_weeks',
    'conservative_care_months',
  ]) {
    if (note[key] !== undefined && clinical[key] === undefined) {
      clinical[key] = note[key];
    }
    if (obs[key] !== undefined && clinical[key] === undefined) {
      clinical[key] = obs[key];
    }
  }

  return {
    ...(input.eligibilityFacts ?? {}),
    procedure_code: input.procedureCode,
    encounter_class: input.encounterClass ?? null,
    payer: input.payer ?? null,
    plan_type: input.planType ?? null,
    facility_id: input.facilityId ?? null,
    age: input.ageYears ?? null,
    diagnosis_codes: input.diagnosisCodes ?? [],
    clinical,
    documents: (note.documents as Record<string, unknown>) ?? {},
    immediate_surgery_justified:
      clinical.immediate_surgery_justified ?? note.immediate_surgery_justified ?? false,
    conservative_care_weeks:
      Number(clinical.conservative_care_weeks ?? note.conservative_care_weeks ?? 0) || 0,
    conservative_care_months:
      Number(clinical.conservative_care_months ?? note.conservative_care_months ?? 0) || 0,
  };
}

/** Sanitize free-text leaves in structured note / observation bags (IMPROVEMENTS #23). */
export function sanitizeStructuredRecord(
  source: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'string') {
      out[key] = sanitizePromptInput(value).text;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = sanitizeStructuredRecord(value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function flattenPrefixed(
  source: Record<string, unknown>,
  _prefix: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    out[k] = coerceBoolish(v);
  }
  return out;
}

function coerceBoolish(v: unknown): unknown {
  if (v === 'true' || v === 'yes' || v === '1') return true;
  if (v === 'false' || v === 'no' || v === '0') return false;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}
