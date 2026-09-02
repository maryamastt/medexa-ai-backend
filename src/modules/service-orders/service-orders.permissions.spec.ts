import 'reflect-metadata';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { ServiceOrdersController } from './service-orders.controller';

describe('ServiceOrdersController permissions (WP-172 / WP-174)', () => {
  const controller = ServiceOrdersController.prototype;

  it('requires clinical:write to create service order', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.createForNote)).toEqual([
      'clinical:write',
    ]);
  });

  it('requires clinical:write to start service order', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.startOrder)).toEqual([
      'clinical:write',
    ]);
  });

  it('requires clinical:write to complete service order', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.completeOrder)).toEqual([
      'clinical:write',
    ]);
  });

  it('requires clinical:write to record patient notification', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.recordPatientNotification)).toEqual([
      'clinical:write',
    ]);
  });

  it('does not attach permissions to read endpoints', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.listForNote)).toBeUndefined();
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.getOrder)).toBeUndefined();
  });
});
