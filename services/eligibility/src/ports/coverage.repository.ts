export interface CoverageRecord {
  memberId: string;
  payerId: string;
  active: boolean;
  validFrom?: string;
  validTo?: string;
}


export interface CoverageRepository {
  findByPatientId(
    patientId: string
  ): Promise<CoverageRecord | null>;
}