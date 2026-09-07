import 'reflect-metadata';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { ConsultationNoteController } from './consultation-note.controller';

describe('ConsultationNoteController permissions (WP-170 / WP-171)', () => {
  const controller = ConsultationNoteController.prototype;

  it('requires clinical:write to create legal consultation note', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.createForEncounter)).toEqual([
      'clinical:write',
    ]);
  });

  it('requires clinical:write to update legal note section', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.updateSection)).toEqual([
      'clinical:write',
    ]);
  });

  it('requires clinical:sign to sign consultation note', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.sign)).toEqual(['clinical:sign']);
  });

  it('does not attach permissions to read endpoints', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.getNote)).toBeUndefined();
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.completeness)).toBeUndefined();
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.signatureReadiness)).toBeUndefined();
  });
});
