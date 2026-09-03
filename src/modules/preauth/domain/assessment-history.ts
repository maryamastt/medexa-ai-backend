/**
 * Pure fold over append-only authorization history events.
 * Used to verify replay matches the current AuthorizationRequest row.
 */

export interface HistoryEvent {
  eventType: string;
  version: number;
  actor: string;
  correlationId?: string | null;
  rulesetHash?: string | null;
  promptHash?: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface FoldedAuthState {
  version: number;
  requirement?: string;
  reviewStatus?: string;
  submissionStatus?: string;
  decisionCode?: string;
  lastEventType?: string;
}

export function foldHistoryEvents(events: HistoryEvent[]): FoldedAuthState {
  const sorted = [...events].sort((a, b) => a.version - b.version || a.createdAt.localeCompare(b.createdAt));
  let state: FoldedAuthState = { version: 0 };
  for (const ev of sorted) {
    state = {
      version: ev.version,
      lastEventType: ev.eventType,
      requirement: pickString(ev.payload, 'requirement') ?? state.requirement,
      reviewStatus: pickString(ev.payload, 'reviewStatus') ?? state.reviewStatus,
      submissionStatus: pickString(ev.payload, 'submissionStatus') ?? state.submissionStatus,
      decisionCode: pickString(ev.payload, 'decisionCode') ?? state.decisionCode,
    };
  }
  return state;
}

function pickString(payload: Record<string, unknown>, key: string): string | undefined {
  const v = payload[key];
  return typeof v === 'string' ? v : undefined;
}
