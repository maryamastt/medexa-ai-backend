import { Injectable } from '@nestjs/common';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { RcmPipelineHandoffController } from './rcm-pipeline-handoff.controller';

describe('RcmPipelineHandoffController permissions (WP-31)', () => {
  const controller = RcmPipelineHandoffController.prototype;

  it('requires preauth:approve for retry endpoint', () => {
    const permissions = Reflect.getMetadata(PERMISSIONS_KEY, controller.retry) as string[];
    expect(permissions).toEqual(['preauth:approve']);
  });
});
