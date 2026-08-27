import { TerminologyMappingService, type TerminologyType } from './terminology-mapping.service';

function setup() {
  const tenantA = '11111111-1111-4111-8111-111111111111';
  const prisma = {
    dictIcd10cm: { findFirst: jest.fn(async ({ where }) => where.code === 'I10' ? { code: 'I10', description: 'Essential hypertension', active: true } : null) },
    dictCpt: { findFirst: jest.fn(async ({ where }) => where.code === '99213' ? { code: '99213', description: 'Office visit', active: true } : null) },
    dictDdc: { findFirst: jest.fn(async ({ where }) => where.code === 'DDC-001' ? { code: 'DDC-001', description: 'Dubai drug', active: true } : null) },
    dictIrdrg: { findFirst: jest.fn(async ({ where }) => where.code === 'IR-001' ? { code: 'IR-001', description: 'IR DRG', active: true } : null) },
    payer: { findFirst: jest.fn(async ({ where }) => where.payerCode === 'INS026' ? { id: 'payer-1', payerCode: 'INS026', name: 'Daman', active: true } : null) },
    facility: { findFirst: jest.fn(async ({ where }) => where.tenantId === tenantA && where.code === 'FAC-1' ? { id: 'facility-1', code: 'FAC-1', name: 'Tenant A Clinic', active: true } : null) },
    appUser: { findFirst: jest.fn(async ({ where }) => where.tenantId === tenantA && where.OR.some((entry: Record<string, string>) => Object.values(entry).includes('clinician-1')) ? { id: 'user-1', displayName: 'Dr One' } : null) },
    denialCode: { findUnique: jest.fn(async ({ where }) => where.code === 'CO-151' ? { code: 'CO-151', description: 'Payment adjusted', effectiveFrom: null, effectiveTo: null } : null) },
  };
  return { service: new TerminologyMappingService(prisma as never), prisma, tenantA };
}

describe('WP-27 terminology and identifier mapping', () => {
  it.each([
    ['ICD10CM', ' i10 ', undefined, 'I10', 'dict_icd10cm'],
    ['CPT', '99213', undefined, '99213', 'dict_cpt'],
    ['DDC', 'ddc-001', undefined, 'DDC-001', 'dict_ddc'],
    ['IR_DRG', 'ir-001', undefined, 'IR-001', 'dict_irdrg'],
    ['PAYER', 'ins026', undefined, 'INS026', 'payer'],
    ['FACILITY', 'fac-1', 'tenant', 'FAC-1', 'facility'],
    ['CLINICIAN', 'clinician-1', 'tenant', 'clinician-1', 'app_user'],
    ['DENIAL_CODE', 'co-151', undefined, 'CO-151', 'denial_code'],
  ] as Array<[TerminologyType, string, string | undefined, string, string]>) (
    'resolves known %s deterministically',
    async (type, code, tenantMarker, canonicalCode, source) => {
      const { service, tenantA } = setup();
      const result = await service.resolve(type, code, {
        tenantId: tenantMarker ? tenantA : undefined,
      });
      expect(result).toMatchObject({ mapped: true, canonicalCode, source, originalCode: code });
    },
  );

  it.each([
    ['ICD10CM', 'ZZZ-FAKE'],
    ['CPT', '00000-FAKE'],
    ['PAYER', 'UNKNOWN-PAYER'],
    ['FACILITY', 'UNKNOWN-FACILITY'],
    ['CLINICIAN', 'UNKNOWN-CLINICIAN'],
    ['DENIAL_CODE', 'XX-999'],
  ] as Array<[TerminologyType, string]>)('flags unknown %s as UNMAPPED', async (type, code) => {
    const { service, tenantA } = setup();
    await expect(service.resolve(type, code, { tenantId: tenantA })).resolves.toMatchObject({
      mapped: false,
      reason: 'UNMAPPED',
      originalCode: code,
    });
  });

  it('does not resolve tenant-owned references across tenants', async () => {
    const { service } = setup();
    await expect(
      service.resolve('FACILITY', 'FAC-1', {
        tenantId: '22222222-2222-4222-8222-222222222222',
      }),
    ).resolves.toMatchObject({ mapped: false, reason: 'UNMAPPED' });
    await expect(
      service.resolve('CLINICIAN', 'clinician-1', {
        tenantId: '22222222-2222-4222-8222-222222222222',
      }),
    ).resolves.toMatchObject({ mapped: false, reason: 'UNMAPPED' });
  });

  it('requires tenant context for facility and clinician resolution', async () => {
    const { service } = setup();
    await expect(service.resolve('FACILITY', 'FAC-1')).resolves.toMatchObject({
      mapped: false,
      reason: 'TENANT_REQUIRED',
    });
  });
});
