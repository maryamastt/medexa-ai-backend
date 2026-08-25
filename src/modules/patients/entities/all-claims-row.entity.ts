export const NO_CLAIM_STATUS = 'NO_CLAIM' as const;

/**
 * Read-only All Claims projection. A row is either one persisted claim or the
 * single placeholder for a tenant patient who has no persisted claims.
 */
export interface AllClaimsRow {
  patientId: string;
  patientMrn: string | null;
  patientName: string;
  patientCreatedAt: string;
  claimId: string | null;
  claimNumber: string | null;
  claimRowId: string | null;
  claimStatus: string;
  caseId: string | null;
  caseRef: string | null;
  caseStatus: string | null;
  serviceSummary: string | null;
  workflowStep: string | null;
  riskLevel: string | null;
  readinessScore: number | null;
  payerName: string | null;
  grossAed: number;
  patientShareAed: number;
  netAed: number;
  createdAt: string;
}
