import { makeDomainEvent } from './domain-events';

/**
 * The §6.2 envelope is a platform contract, not a pre-auth one — ambient
 * listening, rcm-pipeline and reconciliation publish through the same factory.
 * These assertions cover both halves of the change: the canonical shape is
 * emitted, and the deprecated aliases those modules still read keep working.
 */
describe('DomainEventEnvelope — API Spec §6.2', () => {
  it('emits every field the envelope requires', () => {
    const event = makeDomainEvent('preauth.submitted', 'ten-1', {
      serviceOrderId: 'order-9',
    });

    expect(event.id).toEqual(expect.any(String));
    expect(event.type).toBe('preauth.submitted');
    expect(event.version).toBe('1');
    expect(event.occurredAt).toEqual(expect.any(String));
    expect(event.tenantId).toBe('ten-1');
    expect(event.subject).toEqual({ type: 'ORDER', id: 'order-9' });
    expect(event.actor.kind).toBe('SYSTEM');
    expect(event.correlationId).toEqual(expect.any(String));
    expect(event.data).toEqual({ serviceOrderId: 'order-9' });
  });

  it('keeps the deprecated aliases in step with the canonical fields', () => {
    /*
      Not cosmetic: rcm-pipeline-dispatch reads `eventId` / `name` / `payload`
      and scribe-outbox reads `name`. If the two shapes could disagree, a
      consumer reading one set and a consumer reading the other would see
      different events with the same id — which is worse than either shape alone.
    */
    const event = makeDomainEvent('preauth.decided', 'ten-1', { caseId: 'c-1' });

    expect(event.eventId).toBe(event.id);
    expect(event.name).toBe(event.type);
    expect(event.payload).toBe(event.data);
  });

  it('defaults correlationId to the event id when no trace is threaded in', () => {
    // §6.2 makes correlationId required. Leaving it undefined would emit an
    // envelope failing its own contract, and would group every untraced event
    // from every tenant under `undefined` for anyone correlating on it.
    const event = makeDomainEvent('preauth.assessed', 'ten-1', {});
    expect(event.correlationId).toBe(event.id);
  });

  it('honours an explicit correlation id, subject, actor and links', () => {
    const event = makeDomainEvent(
      'preauth.decided',
      'ten-1',
      { caseId: 'c-1' },
      {
        correlationId: 'trace-7',
        subject: { type: 'CASE', id: 'c-1' },
        actor: { kind: 'INTEGRATION', id: 'edch-adapter' },
        links: { self: '/v1/cases/c-1' },
      },
    );

    expect(event.correlationId).toBe('trace-7');
    expect(event.subject).toEqual({ type: 'CASE', id: 'c-1' });
    expect(event.actor.kind).toBe('INTEGRATION');
    expect(event.links).toEqual({ self: '/v1/cases/c-1' });
  });

  describe('subject inference', () => {
    it('prefers the service order — WP-173 makes it the subject', () => {
      const event = makeDomainEvent('preauth.assessed', 'ten-1', {
        serviceOrderId: 'order-1',
        caseId: 'case-1',
        visitId: 'visit-1',
      });
      expect(event.subject).toEqual({ type: 'ORDER', id: 'order-1' });
    });

    it('falls back through authorization, case, claim, then visit', () => {
      expect(
        makeDomainEvent('preauth.decided', 't', { authorizationRequestId: 'a-1' })
          .subject,
      ).toEqual({ type: 'AUTHORIZATION', id: 'a-1' });
      expect(
        makeDomainEvent('case.created', 't', { caseId: 'c-1' }).subject,
      ).toEqual({ type: 'CASE', id: 'c-1' });
      expect(
        makeDomainEvent('eligibility.check.completed', 't', { visitId: 'v-1' })
          .subject,
      ).toEqual({ type: 'VISIT', id: 'v-1' });
    });

    it('names the tenant when the payload identifies no resource', () => {
      /*
        Visibly not a resource id, which is the point: a consumer routing on
        subject.type learns "this event names no resource" rather than being
        handed a plausible-looking id that points at nothing.
      */
      const event = makeDomainEvent('preauth.agent.demoted', 'ten-1', {
        agentId: 'preauth',
      });
      expect(event.subject).toEqual({ type: 'TENANT', id: 'ten-1' });
    });
  });
});
