import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import { TranscribeService } from './transcribe.service';
import { S3ClientService } from '../storage/s3.client';

describe('TranscribeService', () => {
  const s3 = {
    canUseCloudStorage: jest.fn<() => boolean>(),
    documentsBucket: jest.fn<() => string | null>(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reports unconfigured when bucket or role is missing', () => {
    s3.canUseCloudStorage.mockReturnValue(false);
    const service = new TranscribeService(
      { get: () => undefined } as unknown as ConfigService,
      s3 as unknown as S3ClientService,
    );
    expect(service.isConfigured()).toBe(false);
  });

  it('reports configured when cloud storage and role are present', () => {
    s3.canUseCloudStorage.mockReturnValue(true);
    const service = new TranscribeService(
      {
        get: (key: string) =>
          key === 'transcribe.dataAccessRoleArn'
            ? 'arn:aws:iam::123:role/transcribe'
            : 'us-east-1',
      } as unknown as ConfigService,
      s3 as unknown as S3ClientService,
    );
    expect(service.isConfigured()).toBe(true);
  });
});
