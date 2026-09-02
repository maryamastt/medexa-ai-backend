import * as idsys from '../../constants/identifier-systems';
import * as codesys from '../../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  CLAIM_RESPONSE_PROFILE_URL,
  CLAIM_RESPONSE_PROFILE_VERSION,
  type FhirClaimResponse,
} from '../types/claim-response';

export type PreauthLineDecision = 'Approve' | 'Deny' | 'Partial' | 'Pending';

export interface PreauthClaimResponseInput {
  tenantId: string;
  authorizationRequestId: string;
  serviceOrderId: string;
  caseId: string;
  claimRef: string;
  patientId: string;
  payerCode: string;
  payerName: string;
  requirement: string;
  policyRef?: string | null;
  decisionCode?: string | null;
  reviewStatus: string;
  payerDecision: string;
  readinessScore?: number | null;
  necessityNarrative?: string;
  citedRule?: string | null;
  lines: Array<{
    sequence: number;
    code: string;
    description: string;
    authDecision: PreauthLineDecision;
  }>;
}

function mapDecisionCodeToOutcome(
  decisionCode: string | null | undefined,
  payerDecision: string,
): string {
  if (payerDecision === 'Approved') return 'complete';
  if (payerDecision === 'Denied') return 'error';
  if (payerDecision === 'Partial') return 'partial';
  if (decisionCode === 'NOT_REQUIRED') return 'complete';
  if (
    decisionCode === 'ESCALATION_REQUIRED' ||
    decisionCode === 'RULE_NOT_AVAILABLE' ||
    decisionCode === 'CONFLICTING_INFORMATION'
  ) {
    return 'partial';
  }
  return 'queued';
}

function mapLineAuthDecision(
  decisionCode: string | null | undefined,
  payerDecision: string,
): PreauthLineDecision {
  if (payerDecision === 'Approved') return 'Approve';
  if (payerDecision === 'Denied') return 'Deny';
  if (payerDecision === 'Partial') return 'Partial';
  if (decisionCode === 'NOT_REQUIRED') return 'Approve';
  if (decisionCode === 'BLOCKED_RULE_VIOLATION') return 'Deny';
  return 'Pending';
}

/**
 * WP-68 — draft FHIR R4 ClaimResponse for pre-authorization (reviewer artifact).
 */
export function preauthToClaimResponse(
  input: PreauthClaimResponseInput,
): Record<string, unknown> {
  const created = new Date().toISOString();
  const lineDecision = mapLineAuthDecision(input.decisionCode, input.payerDecision);
  const lines =
    input.lines.length > 0
      ? input.lines
      : [
          {
            sequence: 1,
            code: 'UNKNOWN',
            description: 'Service order line',
            authDecision: lineDecision,
          },
        ];

  const resource: FhirClaimResponse = {
    resourceType: 'ClaimResponse',
    id: input.authorizationRequestId,
    meta: {
      versionId: CLAIM_RESPONSE_PROFILE_VERSION,
      profile: [CLAIM_RESPONSE_PROFILE_URL],
    },
    identifier: [
      {
        system: `${idsys.MEDEXA_NAMESPACE}/identifier/authorization-request-id`,
        value: input.authorizationRequestId,
        use: 'official',
      },
      {
        system: `${idsys.MEDEXA_NAMESPACE}/identifier/service-order-id`,
        value: input.serviceOrderId,
        use: 'secondary',
      },
    ],
    status: input.reviewStatus === 'Pending' ? 'draft' : 'active',
    type: {
      coding: [{ system: codesys.CLAIM_TYPE, code: 'professional' }],
    },
    use: 'preauthorization',
    patient: {
      reference: `Patient/${input.patientId}`,
      identifier: { system: idsys.PATIENT_ID, value: input.patientId },
    },
    created,
    insurer: {
      identifier: { system: codesys.PAYER, value: input.payerCode },
      display: input.payerName,
    },
    request: {
      reference: `Claim/${input.caseId}`,
      identifier: { system: idsys.CASE_REF, value: input.claimRef },
    },
    outcome: mapDecisionCodeToOutcome(input.decisionCode, input.payerDecision),
    disposition: input.decisionCode ?? input.requirement,
    preAuthRef: input.policyRef ?? undefined,
    item: lines.map((line) => ({
      itemSequence: line.sequence,
      adjudication: [
        {
          category: {
            coding: [{ code: 'auth-decision', display: 'Authorization decision' }],
          },
          reason: {
            coding: [{ code: line.authDecision, display: line.authDecision }],
            text: `${line.code} — ${line.description}`,
          },
        },
      ],
      extension: [
        {
          url: `${idsys.MEDEXA_NAMESPACE}/StructureDefinition/auth-decision`,
          valueCode: line.authDecision,
        },
      ],
    })),
    processNote: input.necessityNarrative
      ? [{ number: 1, type: 'display', text: input.necessityNarrative }]
      : undefined,
    extension: [
      tenantExtension(input.tenantId),
      {
        url: `${idsys.MEDEXA_NAMESPACE}/StructureDefinition/preauth-requirement`,
        valueCode: input.requirement,
      },
      ...(input.policyRef
        ? [
            {
              url: `${idsys.MEDEXA_NAMESPACE}/StructureDefinition/policy-ref`,
              valueString: input.policyRef,
            },
          ]
        : []),
      ...(input.readinessScore != null
        ? [
            {
              url: `${idsys.MEDEXA_NAMESPACE}/StructureDefinition/readiness-score`,
              valueInteger: input.readinessScore,
            },
          ]
        : []),
      ...(input.citedRule
        ? [
            {
              url: `${idsys.MEDEXA_NAMESPACE}/StructureDefinition/cited-rule`,
              valueString: input.citedRule,
            },
          ]
        : []),
    ],
  };

  return dump(resource as unknown as Record<string, unknown>);
}
