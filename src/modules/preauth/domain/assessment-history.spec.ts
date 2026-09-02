import { foldHistoryEvents } from './assessment-history';

describe('foldHistoryEvents', () => {
  it('replays requirement and review status from ordered events', () => {
    const folded = foldHistoryEvents([
      {
        eventType: 'preauth.assessed',
        version: 1,
        actor: 'system',
        payload: {
          requirement: 'Required',
          reviewStatus: 'Pending',
          submissionStatus: 'NotReady',
          decisionCode: 'BLOCKED_MISSING_INFORMATION',
        },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        eventType: 'preauth.reviewed',
        version: 2,
        actor: 'reviewer',
        payload: {
          reviewStatus: 'Approved',
          submissionStatus: 'Ready',
        },
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    ]);
    expect(folded.version).toBe(2);
    expect(folded.requirement).toBe('Required');
    expect(folded.reviewStatus).toBe('Approved');
    expect(folded.submissionStatus).toBe('Ready');
    expect(folded.lastEventType).toBe('preauth.reviewed');
  });
});
