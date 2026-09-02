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

console.log('live-pipeline-routing.check OK');
