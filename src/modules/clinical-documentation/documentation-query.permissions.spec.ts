import 'reflect-metadata';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { DocumentationQueryController } from './documentation-query.controller';

/**
 * WP-175 authorization contract.
 *
 * `preauth:approve` is the established reviewer scope — see
 * `common/auth/scopes.ts` ROLE_SCOPES.reviewer which includes
 * Scope.PREAUTH_APPROVE ("Human-in-the-loop approval (WP-69). Held by reviewers").
 */
describe('DocumentationQueryController permissions (WP-175)', () => {
  const controller = DocumentationQueryController.prototype;

  it('requires preauth:approve for raise', () => {
    const permissions = Reflect.getMetadata(
      PERMISSIONS_KEY,
      controller.raise,
    ) as string[];
    expect(permissions).toEqual(['preauth:approve']);
  });

  it('requires preauth:approve for close', () => {
    const permissions = Reflect.getMetadata(
      PERMISSIONS_KEY,
      controller.close,
    ) as string[];
    expect(permissions).toEqual(['preauth:approve']);
  });

  it('requires clinical:write for respond', () => {
    const permissions = Reflect.getMetadata(
      PERMISSIONS_KEY,
      controller.respond,
    ) as string[];
    expect(permissions).toEqual(['clinical:write']);
  });

  it('does not attach permissions to read endpoints', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.listForNote)).toBeUndefined();
    expect(Reflect.getMetadata(PERMISSIONS_KEY, controller.getOne)).toBeUndefined();
  });
});
