import { DiagnosisType } from '@prisma/client';
import {
  activityTypeForPriorRequest,
  diagnosisTypeForPriorRequest,
  formatIcdForPriorRequest,
  priorRequestXml,
  validatePriorRequestXml,
  type PriorRequestContext,
} from '../services/prior-request-xml.service';
import {
  deriveOverallDecision,
  mapActivityEndToExpiresAt,
  parsePriorAuthorizationXml,
} from '../services/prior-authorization-xml.service';
import {
  classifyDivergence,
  computeRollingAccuracy,
  isShadowDivergence,
  normalizeDecisionLabel,
  parseAgentMode,
  resolveGraduationMode,
  wilsonLowerBound,
} from './shadow-graduation';
import { AgentMode, GRADUATION_THRESHOLDS } from '../constants/agent-mode';

const FIXED_NOW = new Date('2026-08-06T10:55:00.000Z');

describe('PriorRequest XML', () => {
  const baseCtx: PriorRequestContext = {
    priorRequestId: 'REQ-99887722',
    senderId: 'DHA-F-0012345',
    receiverId: 'TPA-001',
    facilityId: 'DHA-F-0012345',
    encounterType: '2',
    patientId: 'P10029384',
    emiratesId: '784-1990-1234567-1',
    clinicianLicenseId: 'DHA-P-0098765',
    diagnoses: [
      { type: 'Principal', code: 'M545' },
      { type: 'Secondary', code: 'I10' },
    ],
    activities: [
      {
        id: '1',
        start: new Date('2026-08-06T11:00:00.000Z'),
        type: '3',
        code: '72148',
        quantity: '1.00',
        net: '1200.00',
        clinicianNotes:
          'Patient presents chronic lower back pain non-responsive to conservative therapies. MRI requested.',
      },
      {
        id: '2',
        start: new Date('2026-08-06T11:00:00.000Z'),
        type: '5',
        code: '00123-456-78',
        quantity: '2.00',
        net: '85.50',
        clinicianNotes: 'Post-procedural pain management',
      },
    ],
    clinicianNotes: 'MRI requested',
    dispositionFlag: 'PRODUCTION',
    activityStart: new Date('2026-08-06T11:00:00.000Z'),
  };

  it('formats ICD codes without decimal points', () => {
    expect(formatIcdForPriorRequest('M54.5')).toBe('M545');
  });

  it('maps diagnosis types for PriorRequest', () => {
    expect(diagnosisTypeForPriorRequest(DiagnosisType.Principal, 0)).toBe('Principal');
    expect(diagnosisTypeForPriorRequest(DiagnosisType.Secondary, 1)).toBe('Secondary');
  });

  it('detects drug barcode activity type 5', () => {
    expect(activityTypeForPriorRequest('CPT', '00123-456-78')).toBe('5');
    expect(activityTypeForPriorRequest('CPT', '72148')).toBe('3');
  });

  it('renders official PriorRequest shape', () => {
    const xml = priorRequestXml(baseCtx, FIXED_NOW);
    expect(xml).toContain('<PriorRequest');
    expect(xml).toContain('<SenderID>DHA-F-0012345</SenderID>');
    expect(xml).toContain('<ReceiverID>TPA-001</ReceiverID>');
    expect(xml).toContain('<Type>2</Type>');
    expect(xml).toContain('<Code>M545</Code>');
    expect(xml).toContain('<Code>72148</Code>');
    expect(xml).toContain('<Type>5</Type>');
    expect(validatePriorRequestXml(xml)).toEqual([]);
  });
});

describe('PriorAuthorization XML', () => {
  const sampleResponse = `<?xml version="1.0" encoding="utf-8"?>
<PriorAuthorization xmlns:xsi="http://w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="PriorAuthorization.xsd">
  <Header>
    <SenderID>TPA-001</SenderID>
    <ReceiverID>DHA-F-0012345</ReceiverID>
    <TransactionDate>06/08/2026 15:30</TransactionDate>
    <RecordCount>1</RecordCount>
    <DispositionFlag>PRODUCTION</DispositionFlag>
  </Header>
  <Authorization>
    <FacilityID>DHA-F-0012345</FacilityID>
    <PriorRequestID>REQ-99887722</PriorRequestID>
    <ID>AUTH-2026-883910</ID>
    <Patient><ID>P10029384</ID></Patient>
    <Activity>
      <ID>1</ID><Status>Approved</Status>
      <Start>06/08/2026</Start><End>05/09/2026</End>
      <ApprovedNet>1200.00</ApprovedNet><PatientShare>120.00</PatientShare><PayerShare>1080.00</PayerShare>
      <DenialCode></DenialCode><Note>Procedure approved</Note>
    </Activity>
    <Activity>
      <ID>2</ID><Status>Denied</Status>
      <Start>06/08/2026</Start><End>06/08/2026</End>
      <ApprovedNet>0.00</ApprovedNet><PatientShare>0.00</PatientShare><PayerShare>0.00</PayerShare>
      <DenialCode>DHA-DENIAL-402</DenialCode><Note>Medication denied</Note>
    </Activity>
  </Authorization>
</PriorAuthorization>`;

  it('parses payer response and rolls up Partial decision', () => {
    const parsed = parsePriorAuthorizationXml(sampleResponse);
    expect(parsed.priorRequestId).toBe('REQ-99887722');
    expect(parsed.authorizationNumber).toBe('AUTH-2026-883910');
    // LLD §3.5 DecisionStatus stores 'PartiallyApproved'; the API wire form
    // ('PARTIAL', §5.6) is projected at the edge by toApiPayerDecision.
    expect(parsed.overallDecision).toBe('PartiallyApproved');
    expect(parsed.activities).toHaveLength(2);
  });

  it('maps activity end date to ISO expiresAt', () => {
    expect(mapActivityEndToExpiresAt('05/09/2026')).toBe('2026-09-05T23:59:59.000Z');
  });

  it('deriveOverallDecision handles all-approved', () => {
    expect(deriveOverallDecision(['Approved', 'Approved'])).toBe('Approved');
  });
});

describe('Shadow graduation', () => {
  it('detects divergence between human and agent labels', () => {
    expect(isShadowDivergence('AUTH_REQUIRED', 'NOT_REQUIRED')).toBe(true);
    expect(isShadowDivergence('Required', 'AUTH_REQUIRED')).toBe(false);
    expect(isShadowDivergence('AUTH_REQUIRED', 'AUTH_REQUIRED')).toBe(false);
  });

  it('computes rolling accuracy', () => {
    expect(computeRollingAccuracy(0, 0, true)).toBe(100);
    expect(computeRollingAccuracy(9, 90, false)).toBe(81);
  });

  it('graduates Shadow → Assist → Autonomous by thresholds', () => {
    // Below the minimum volume nothing graduates, however good the point estimate.
    expect(resolveGraduationMode(100, 10)).toBe('Shadow');
    expect(resolveGraduationMode(85, 200)).toBe('Shadow');
    // A Wilson lower bound needs both accuracy and volume; 96% over 200 clears
    // ASSIST's 88% but not AUTONOMOUS's 96%.
    expect(resolveGraduationMode(96, 200)).toBe('Assist');
    expect(resolveGraduationMode(99.5, 2000)).toBe('Autonomous');
  });

  it('never lets a point estimate outrun its sample size', () => {
    // 100% over 30 cases: the bound is ~0.89, so ASSIST but not AUTONOMOUS.
    expect(wilsonLowerBound(30, 30)).toBeLessThan(
      GRADUATION_THRESHOLDS[AgentMode.AUTONOMOUS],
    );
    expect(wilsonLowerBound(30, 30)).toBeGreaterThanOrEqual(
      GRADUATION_THRESHOLDS[AgentMode.ASSIST],
    );
    expect(wilsonLowerBound(0, 0)).toBe(0);
  });

  it('classifies an under-call as the expensive divergence', () => {
    expect(classifyDivergence('AUTH_REQUIRED', 'NOT_REQUIRED')).toBe('UNDER_CALL');
    expect(classifyDivergence('NOT_REQUIRED', 'AUTH_REQUIRED')).toBe('OVER_CALL');
    expect(classifyDivergence('AUTH_REQUIRED', 'CONDITIONAL')).toBe('OTHER');
    expect(classifyDivergence('AUTH_REQUIRED', 'Required')).toBe('NONE');
  });

  it('penalises an under-call more heavily than an over-call', () => {
    const over = computeRollingAccuracy(49, 100, false, 'OVER_CALL');
    const under = computeRollingAccuracy(49, 100, false, 'UNDER_CALL');
    expect(under).toBeLessThan(over);
    expect(over).toBe(98);
  });

  it('reads a persisted mode back, failing closed on anything unrecognised', () => {
    expect(parseAgentMode('AUTONOMOUS')).toBe(AgentMode.AUTONOMOUS);
    expect(parseAgentMode('Assist')).toBe(AgentMode.ASSIST);
    expect(parseAgentMode('nonsense')).toBe(AgentMode.SHADOW);
    expect(parseAgentMode(null)).toBe(AgentMode.SHADOW);
  });

  it('normalizes decision labels', () => {
    expect(normalizeDecisionLabel('ReadyForHumanReview')).toBe('READY_FOR_HUMAN_REVIEW');
  });
});
