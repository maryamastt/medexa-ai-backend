import { EventBridgeClientService } from '../../infrastructure/events/eventbridge.client';
import { WP31_DOMAIN_EVENT } from './rcm-pipeline.constants';
import { RcmPipelineDispatchService } from './services/rcm-pipeline-dispatch.service';

describe('RcmPipelineDispatchService (WP-31)', () => {
  it('publishes case.ready_for_rcm via EventBridge abstraction', async () => {
    const eventBridge = {
      putEvent: jest.fn().mockResolvedValue({ stub: false, failedEntryCount: 0 }),
    };
    const service = new RcmPipelineDispatchService(
      eventBridge as unknown as EventBridgeClientService,
    );

    const result = await service.dispatch({
      eventId: '00000000-0000-4000-8000-000000000099',
      tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      payload: {
        schemaVersion: '1',
        caseId: '11111111-1111-4111-8111-111111111111',
        consultationNoteId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        visitId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        encounterId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        workflowStep: 'READY_FOR_ELIGIBILITY',
        signedAt: '2026-09-02T10:00:00.000Z',
        contentHashHex: 'cafebabe',
      },
    });

    expect(eventBridge.putEvent).toHaveBeenCalledWith(
      WP31_DOMAIN_EVENT,
      expect.objectContaining({
        name: WP31_DOMAIN_EVENT,
        tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        payload: expect.objectContaining({
          caseId: '11111111-1111-4111-8111-111111111111',
        }),
      }),
    );
    expect(result.accepted).toBe(true);
    expect(result.detailType).toBe(WP31_DOMAIN_EVENT);
  });
});
