import { ConflictException, ExecutionContext, CallHandler } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { IdempotencyInterceptor } from './idempotency.interceptor';

describe('IdempotencyInterceptor', () => {
  let interceptor: IdempotencyInterceptor;
  let prismaMock: any;
  let contextMock: any;
  let nextMock: CallHandler;
  let requestMock: any;
  let responseMock: any;

  const tenantId = '11111111-1111-4111-8111-111111111111';

  beforeEach(() => {
    prismaMock = {
      db: {
        idempotencyRecord: {
          findFirst: jest.fn(),
          create: jest.fn(),
          updateMany: jest.fn(),
          deleteMany: jest.fn(),
        },
      },
    };

    requestMock = {
      headers: {},
      params: {},
      method: 'POST',
      url: '/api/denials/10000000-0000-0000-0000-000000000001/submit-appeal',
      body: { comment: 'Test rebuttal' },
      principal: { tenantId },
    };

    responseMock = {
      statusCode: 200,
      status: jest.fn().mockReturnThis(),
    };

    contextMock = {
      switchToHttp: () => ({
        getRequest: () => requestMock,
        getResponse: () => responseMock,
      }),
    };

    nextMock = {
      handle: jest.fn().mockReturnValue(of({ success: true, transactionReference: 'TXN-123' })),
    };

    interceptor = new IdempotencyInterceptor(prismaMock as any);
  });

  it('generates a deterministic fallback key for appeal submission when Idempotency-Key header is omitted', async () => {
    requestMock.params = { id: '10000000-0000-0000-0000-000000000001' };
    prismaMock.db.idempotencyRecord.findFirst.mockResolvedValue(null);
    prismaMock.db.idempotencyRecord.create.mockResolvedValue({});

    const result$ = await interceptor.intercept(contextMock, nextMock);
    await new Promise((resolve) => result$.subscribe(resolve));

    expect(prismaMock.db.idempotencyRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId,
          key: 'appeal-submit:11111111-1111-4111-8111-111111111111:10000000-0000-0000-0000-000000000001',
          state: 'InProgress',
        }),
      }),
    );
    expect(nextMock.handle).toHaveBeenCalled();
  });

  it('replays cached response without calling handler when request was already Completed', async () => {
    requestMock.headers['idempotency-key'] = 'custom-key-1';
    const cachedResponse = { success: true, transactionReference: 'TXN-CACHED' };

    prismaMock.db.idempotencyRecord.findFirst.mockResolvedValue({
      tenantId,
      key: 'custom-key-1',
      endpoint: 'POST /api/denials/10000000-0000-0000-0000-000000000001/submit-appeal',
      fingerprint: require('crypto').createHash('sha256').update(JSON.stringify(requestMock.body)).digest('hex'),
      state: 'Completed',
      responseStatus: 200,
      responseBody: cachedResponse,
    });

    const result$ = await interceptor.intercept(contextMock, nextMock);
    const data = await new Promise((resolve) => result$.subscribe(resolve));

    expect(data).toEqual(cachedResponse);
    expect(nextMock.handle).not.toHaveBeenCalled();
    expect(responseMock.status).toHaveBeenCalledWith(200);
  });

  it('throws ConflictException (409) when a request with the same key is InProgress', async () => {
    requestMock.headers['idempotency-key'] = 'custom-key-2';

    prismaMock.db.idempotencyRecord.findFirst.mockResolvedValue({
      tenantId,
      key: 'custom-key-2',
      endpoint: 'POST /api/denials/10000000-0000-0000-0000-000000000001/submit-appeal',
      fingerprint: require('crypto').createHash('sha256').update(JSON.stringify(requestMock.body)).digest('hex'),
      state: 'InProgress',
    });

    await expect(interceptor.intercept(contextMock, nextMock)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(nextMock.handle).not.toHaveBeenCalled();
  });

  it('throws ConflictException (409) when the same idempotency key is used with a different payload', async () => {
    requestMock.headers['idempotency-key'] = 'custom-key-3';

    prismaMock.db.idempotencyRecord.findFirst.mockResolvedValue({
      tenantId,
      key: 'custom-key-3',
      endpoint: 'POST /api/denials/10000000-0000-0000-0000-000000000001/submit-appeal',
      fingerprint: 'different-hash',
      state: 'Completed',
    });

    await expect(interceptor.intercept(contextMock, nextMock)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(nextMock.handle).not.toHaveBeenCalled();
  });

  it('cleans up InProgress record on downstream error so retry is permitted', async () => {
    requestMock.headers['idempotency-key'] = 'retryable-key';
    prismaMock.db.idempotencyRecord.findFirst.mockResolvedValue(null);
    prismaMock.db.idempotencyRecord.create.mockResolvedValue({});
    nextMock.handle = jest.fn().mockReturnValue(throwError(() => new Error('Downstream failure')));

    const result$ = await interceptor.intercept(contextMock, nextMock);

    await expect(new Promise((resolve, reject) => result$.subscribe({ next: resolve, error: reject }))).rejects.toThrow(
      'Downstream failure',
    );

    expect(prismaMock.db.idempotencyRecord.deleteMany).toHaveBeenCalledWith({
      where: {
        tenantId,
        key: 'retryable-key',
        state: 'InProgress',
      },
    });
  });
});
