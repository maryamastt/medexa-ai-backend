import { routeFromPreauth, routeFromScrub, routeFromRecon } from './live-pipeline-routing';

// ponytail: minimal self-check — fails if routing helpers regress
const preauthDocGate = routeFromPreauth({
  decisionCode: 'BLOCKED_MISSING_INFORMATION',
  recommendation: { action: 'REQUEST_INFO' },
});
console.assert(preauthDocGate.takenRoute === 'doc_gate', 'doc_gate route');

const scrubBlocked = routeFromScrub({ passed: false, blockers: [], findings: [] } as never);
console.assert(scrubBlocked.takenRoute === 'scrub_blocked', 'scrub_blocked route');

const reconInvestigate = routeFromRecon({
  agentKey: 'reconciliation',
  decision: 'OPEN',
  recommendedAction: 'Investigate',
  explanation: 'test',
  confidence: 1,
  citedRuleIds: [],
  rollup: {
    billedAed: 0,
    paidAed: 0,
    varianceAed: 0,
    status: 'UNMATCHED',
    investigationStatus: 'OPEN',
  },
  lines: [],
  exceptions: [{ kind: 'UNMATCHED', activityId: 'X', status: 'OPEN' }],
  actions: { shouldPost: false, varianceCase: null, denialHandoff: null },
});
console.assert(reconInvestigate.takenRoute === 'investigate', 'investigate route');

const reconDenials = routeFromRecon({
  agentKey: 'reconciliation',
  decision: 'OPEN_VARIANCE',
  recommendedAction: 'Route to denial',
  explanation: 'test underpay',
  confidence: 1,
  citedRuleIds: [],
  rollup: {
    billedAed: 350,
    paidAed: 0,
    varianceAed: 350,
    status: 'UNDERPAID',
    investigationStatus: 'NONE',
  },
  lines: [],
  exceptions: [],
  actions: {
    shouldPost: false,
    varianceCase: {
      amountAed: 350,
      reasonCode: 'GENUINE_UNDERPAYMENT',
      denialCodeId: 'PRCE-002',
      reason: 'Full denial',
    },
    denialHandoff: {
      claimId: 'CLM-1',
      caseId: 'case-1',
      payerId: 'payer-1',
      amountAed: 350,
      denialCode: 'PRCE-002',
      denialReason: 'Full denial',
      reasonCode: 'GENUINE_UNDERPAYMENT',
      remittanceId: 'rem-1',
    },
  },
});
console.assert(reconDenials.takenRoute === 'denials', 'denials route');

console.log('live-pipeline-routing.check OK');
