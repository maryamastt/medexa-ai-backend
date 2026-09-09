import {
  demoCaseDecisionFromCode,
  readinessFromDecisionCode,
} from './demo-agent-orchestrator.service';

describe('demo preauth decision mapping (PreauthDecisionCode)', () => {
  it('maps NOT_REQUIRED to demo NOT_REQUIRED', () => {
    expect(demoCaseDecisionFromCode('NOT_REQUIRED')).toBe('NOT_REQUIRED');
  });

  it('maps READY_FOR_HUMAN_REVIEW to APPROVED', () => {
    expect(demoCaseDecisionFromCode('READY_FOR_HUMAN_REVIEW')).toBe('APPROVED');
  });

  it('maps BLOCKED_MISSING_INFORMATION to REVIEW', () => {
    expect(demoCaseDecisionFromCode('BLOCKED_MISSING_INFORMATION')).toBe('REVIEW');
  });

  it('maps BLOCKED_RULE_VIOLATION to DENIED', () => {
    expect(demoCaseDecisionFromCode('BLOCKED_RULE_VIOLATION')).toBe('DENIED');
  });

  it('maps RULE_NOT_AVAILABLE to REVIEW', () => {
    expect(demoCaseDecisionFromCode('RULE_NOT_AVAILABLE')).toBe('REVIEW');
  });
});

describe('readinessFromDecisionCode', () => {
  it('scores clear paths high', () => {
    expect(readinessFromDecisionCode('READY_FOR_HUMAN_REVIEW')).toBe(90);
  });

  it('scores doc gate mid', () => {
    expect(readinessFromDecisionCode('BLOCKED_MISSING_INFORMATION')).toBe(55);
  });
});
