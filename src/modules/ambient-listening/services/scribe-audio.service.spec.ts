import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ScribeAudioService } from './scribe-audio.service';
import { S3ClientService } from '../../../infrastructure/storage/s3.client';

describe('ScribeAudioService', () => {
  const s3 = {
    canUseCloudStorage: jest.fn<() => boolean>(),
    putObject: jest.fn<
      () => Promise<{ stub: boolean; bucket?: string; key: string }>
    >(),
    listObjectKeys: jest.fn<() => Promise<string[]>>(),
    getObject: jest.fn<() => Promise<Buffer | null>>(),
    documentsBucket: jest.fn<() => string | null>(),
    buildS3Uri: jest
      .fn<(bucket: string, key: string) => string>()
      .mockImplementation((bucket, key) => `s3://${bucket}/${key}`),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    s3.canUseCloudStorage.mockReturnValue(false);
    s3.putObject.mockResolvedValue({ stub: false, bucket: 'bucket', key: 'key' });
  });

  it('stores chunks in memory when cloud storage is unavailable', async () => {
    const service = new ScribeAudioService(s3 as unknown as S3ClientService);
    await service.storeChunk('session', 'tenant', 0, Buffer.from('abc'));
    await service.storeChunk('session', 'tenant', 1, Buffer.from('def'));

    const assembled = await service.assembleRecording({
      sessionId: 'session',
      tenantId: 'tenant',
    });

    expect(assembled?.buffer.toString()).toBe('abcdef');
    expect(s3.putObject).not.toHaveBeenCalled();
  });

  it('uploads assembled audio to S3 when cloud storage is enabled', async () => {
    s3.canUseCloudStorage.mockReturnValue(true);
    s3.putObject.mockResolvedValue({
      stub: false,
      bucket: 'clinical-bucket',
      key: 'scribe-audio/tenant/session/recording.webm',
    });

    const service = new ScribeAudioService(s3 as unknown as S3ClientService);
    const assembled = await service.assembleRecording({
      sessionId: 'session',
      tenantId: 'tenant',
      inlineAudio: Buffer.from('audio-bytes'),
      contentType: 'audio/webm',
    });

    expect(s3.putObject).toHaveBeenCalled();
    expect(assembled?.s3Uri).toBe(
      's3://clinical-bucket/scribe-audio/tenant/session/recording.webm',
    );
  });
});
