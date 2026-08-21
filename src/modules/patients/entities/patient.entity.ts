export interface PatientEntity {
  id: string;
  tenantId: string;
  emiratesIdEnc: Buffer;
  emiratesIdHash: string;
  mrn?: string | null;
  fullNameEnc: Buffer;
  dateOfBirth?: Date | null;
  gender?: 'MALE' | 'FEMALE' | 'OTHER' | 'UNKNOWN' | null;
  nationality?: string | null;
  contactPhoneEnc?: Buffer | null;
  contactEmail?: string | null;
  passportNumberEnc?: Buffer | null;
  city?: string | null;
  fhirPatientId?: string | null;
  source: 'SCRIBE' | 'HIS_INGEST' | 'PORTAL' | 'MANUAL';
  createdBy: string;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date | null;
}

export interface PatientApiResponse {
  id: string;
  rowId: string;
  tenantId?: string;
  fhirPatientId?: string | null;
  emiratesId: string;
  emiratesIdMasked: string;
  emiratesIdHash: string;
  mrn?: string | null;
  fullName: string;
  dateOfBirth?: string | null;
  gender?: string | null;
  nationality?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  city?: string | null;
  source: string;
  createdAt: string;
  updatedAt: string;
}
