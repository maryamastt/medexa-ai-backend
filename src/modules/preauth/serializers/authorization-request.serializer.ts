import {
  toApiPayerDecision,
  toApiReviewStatus,
  toApiSubmissionStatus,
} from '../constants/preauth-enums';

export function serializeAuthorizationRequest(row: {
  id: string;
  tenantId: string;
  serviceOrderId: string | null;
  requirement: string;
  reviewStatus: string;
  submissionStatus: string;
  payerDecision: string;
  expiresAt?: Date | null;
  approvalLikelihood?: number | null;
  topFactors?: unknown;
  missingDocuments?: unknown;
  necessityNarrative?: string;
  fhirClaimresponseId?: string | null;
  createdAt: Date;
  updatedAt: Date;
  documentRequirements?: Array<{
    id: string;
    label: string;
    kind: string;
    state: string;
    note?: string | null;
    requiredBy?: unknown;
  }>;
  ruleLayerResults?: Array<{
    id: string;
    layer: string;
    outcome: string;
    ruleId?: string | null;
    sourceRegister?: string;
    ruleKey?: string;
    reason: string;
    evaluatedAt: Date;
  }>;
  serviceOrder?: {
    id: string;
    code: string;
    description: string;
    authRequirement: string;
    authorizationNumber?: string | null;
    releaseState: string;
    [key: string]: unknown;
  } | null;
}) {
  return {
    id: row.id,
    tenantId: row.tenantId,
    serviceOrderId: row.serviceOrderId,
    requirement: row.requirement,
    reviewStatus: row.reviewStatus,
    apiReviewStatus: toApiReviewStatus(row.reviewStatus),
    submissionStatus: row.submissionStatus,
    apiSubmissionStatus: toApiSubmissionStatus(row.submissionStatus),
    payerDecision: row.payerDecision,
    apiPayerDecision: toApiPayerDecision(row.payerDecision),
    expiresAt: row.expiresAt ?? null,
    approvalLikelihood: row.approvalLikelihood ?? null,
    topFactors: row.topFactors ?? [],
    missingDocuments: row.missingDocuments ?? [],
    necessityNarrative: row.necessityNarrative ?? '',
    fhirClaimresponseId: row.fhirClaimresponseId ?? null,
    documents: (row.documentRequirements ?? []).map((d) => ({
      id: d.id,
      label: d.label,
      kind: d.kind,
      state: d.state,
      note: d.note ?? null,
      requiredBy: d.requiredBy ?? null,
    })),
    medicalNecessity: {
      layers: (row.ruleLayerResults ?? []).map((r) => ({
        id: r.id,
        layer: r.layer,
        outcome: r.outcome,
        ruleId: r.ruleId,
        reason: r.reason,
        evaluatedAt: r.evaluatedAt,
      })),
    },
    serviceOrder: row.serviceOrder
      ? {
          id: row.serviceOrder.id,
          code: row.serviceOrder.code,
          description: row.serviceOrder.description,
          authRequirement: row.serviceOrder.authRequirement,
          authorizationNumber: row.serviceOrder.authorizationNumber ?? null,
          releaseState: row.serviceOrder.releaseState,
        }
      : null,
    audit: {
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
  };
}
