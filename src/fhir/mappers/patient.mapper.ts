import type { Patient } from '@prisma/client';
import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension, type Extension } from '../types/base';
import {
  PATIENT_PROFILE_URL,
  PATIENT_PROFILE_VERSION,
  type FhirPatient,
} from '../types/patient';

/** Optional PHI columns not yet on Nest Patient — accepted on mapper enrichment. */
export type PatientRow = Pick<
  Patient,
  | 'id'
  | 'tenantId'
  | 'mrn'
  | 'emiratesId'
  | 'fullName'
  | 'createdAt'
  | 'updatedAt'
  | 'deletedAt'
> & {
  gender?: string | null;
  dateOfBirth?: Date | string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  city?: string | null;
  nationality?: string | null;
  passportNumber?: string | null;
};

function idValue(resource: Record<string, unknown>, system: string): string | undefined {
  const list = (resource.identifier as Array<{ system?: string; value?: string }>) ?? [];
  return list.find((i) => i.system === system)?.value;
}

/** WP-32 — patient row → FHIR Patient (read-only mapper; no side effects). */
export function patientToFhir(patient: PatientRow): Record<string, unknown> {
  const identifiers = [
    { system: idsys.PATIENT_ID, value: patient.id, use: 'usual' },
  ];
  if (patient.emiratesId) {
    identifiers.push({
      system: idsys.EMIRATES_ID,
      value: patient.emiratesId,
      use: 'official',
    });
  }
  if (patient.mrn) {
    identifiers.push({ system: idsys.MRN, value: patient.mrn, use: 'usual' });
  }
  if (patient.passportNumber) {
    identifiers.push({
      system: idsys.PASSPORT,
      value: patient.passportNumber,
      use: 'secondary',
    });
  }

  const names = patient.fullName
    ? [{ use: 'official', text: patient.fullName }]
    : [];

  const telecom = [];
  if (patient.contactPhone) {
    telecom.push({ system: 'phone', value: patient.contactPhone, use: 'mobile' });
  }
  if (patient.contactEmail) {
    telecom.push({ system: 'email', value: patient.contactEmail, use: 'home' });
  }

  const addresses = patient.city ? [{ use: 'home', city: patient.city }] : [];

  const extensions: Extension[] = [tenantExtension(patient.tenantId)];
  if (patient.nationality) {
    extensions.push({
      url: codesys.PATIENT_NATIONALITY_EXTENSION,
      valueString: patient.nationality,
    });
  }

  const birth =
    patient.dateOfBirth instanceof Date
      ? patient.dateOfBirth.toISOString().slice(0, 10)
      : typeof patient.dateOfBirth === 'string'
        ? patient.dateOfBirth.slice(0, 10)
        : undefined;

  const resource: FhirPatient = {
    resourceType: 'Patient',
    id: patient.id,
    meta: { versionId: PATIENT_PROFILE_VERSION, profile: [PATIENT_PROFILE_URL] },
    identifier: identifiers,
    active: patient.deletedAt == null,
    name: names,
    telecom,
    gender: patient.gender
      ? codesys.GENDER_DB_TO_FHIR[patient.gender] ?? patient.gender
      : undefined,
    birthDate: birth,
    address: addresses,
    extension: extensions,
  };
  return dump(resource as unknown as Record<string, unknown>);
}

/** Round-trip helper — FHIR → plain patient fields (caller persists). */
export function fhirToPatientFields(
  resource: Record<string, unknown>,
  tenantId: string,
): Partial<PatientRow> & { tenantId: string } {
  const names = (resource.name as Array<{ text?: string; given?: string[]; family?: string }>) ?? [];
  let fullName: string | undefined;
  if (names[0]) {
    fullName =
      names[0].text ||
      [names[0].given?.join(' '), names[0].family].filter(Boolean).join(' ') ||
      undefined;
  }
  let contactPhone: string | undefined;
  let contactEmail: string | undefined;
  for (const t of (resource.telecom as Array<{ system?: string; value?: string }>) ?? []) {
    if (t.system === 'phone') contactPhone = t.value;
    if (t.system === 'email') contactEmail = t.value;
  }
  const addresses = (resource.address as Array<{ city?: string }>) ?? [];
  let nationality: string | undefined;
  for (const ext of (resource.extension as Extension[]) ?? []) {
    if (ext.url === codesys.PATIENT_NATIONALITY_EXTENSION) nationality = ext.valueString;
  }
  return {
    tenantId,
    id: (resource.id as string) || idValue(resource, idsys.PATIENT_ID),
    emiratesId: idValue(resource, idsys.EMIRATES_ID) ?? null,
    mrn: idValue(resource, idsys.MRN) ?? '',
    fullName: fullName ?? null,
    gender: resource.gender
      ? codesys.GENDER_FHIR_TO_DB[resource.gender as string] ?? (resource.gender as string)
      : null,
    dateOfBirth: (resource.birthDate as string) ?? null,
    contactPhone: contactPhone ?? null,
    contactEmail: contactEmail ?? null,
    city: addresses[0]?.city ?? null,
    nationality: nationality ?? null,
    passportNumber: idValue(resource, idsys.PASSPORT) ?? null,
  };
}
