import { Injectable } from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import { Permission } from '../../accounts/entities/permission.entity';
import { RolePermission } from '../../accounts/entities/role-permission.entity';
import { Role } from '../../accounts/entities/role.entity';
import { Tenant } from '../../accounts/entities/tenant.entity';
import { User } from '../../accounts/entities/user.entity';
import { Coverage } from '../../encounters/entities/coverage.entity';
import { Facility } from '../../encounters/entities/facility.entity';
import { Patient } from '../../encounters/entities/patient.entity';
import { Payer } from '../../encounters/entities/payer.entity';
import { Visit } from '../../encounters/entities/visit.entity';
import { EligibilityError } from '../eligibility.error';
import { EligibilityService } from '../eligibility.service';
import { EligibilityOutcome, NetworkStatus } from '../eligibility.types';
import { EligibilityBypass } from '../entities/eligibility-bypass.entity';
import { EligibilityCheck } from '../entities/eligibility-check.entity';
import { EligibilityReview } from '../entities/eligibility-review.entity';
import { ELIGIBILITY_QA_SCENARIOS } from './eligibility-qa-scenarios';
import { hashPhi } from '../../../infrastructure/database/phi-crypto';
import { persistVisitEligibilityState } from '../services/eligibility-outcome-sync';

export { ELIGIBILITY_QA_SCENARIOS } from './eligibility-qa-scenarios';
const PERMISSIONS = ['eligibility:read', 'eligibility:run', 'eligibility:bypass', 'visits:write'] as const;

async function ensurePrismaTenantRow(
  manager: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  row: { id: string; name: string; slug: string; status: string },
): Promise<void> {
  // Prisma clinical tables FK to `tenant`; TypeORM accounts Tenant maps to `tenants`.
  await manager.query(
    `INSERT INTO tenant (id, name, slug, status, region, settings, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'me-central-1', '{}'::jsonb, NOW(), NOW())
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       slug = EXCLUDED.slug,
       status = EXCLUDED.status,
       updated_at = NOW()`,
    [row.id, row.name, row.slug, row.status],
  );
}

async function ensureAppUserRow(
  manager: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  row: {
    id: string;
    tenantId: string;
    cognitoSub: string;
    email: string;
    displayName: string;
  },
): Promise<string> {
  const saved = (await manager.query(
    `INSERT INTO app_user (
      id, tenant_id, cognito_sub, email, display_name, status,
      mfa_enabled, created_by, updated_by, created_at, updated_at
    )
    VALUES ($1, $2, $3, $4, $5, 'ACTIVE', false, 'eligibility-qa-seed', 'eligibility-qa-seed', NOW(), NOW())
    ON CONFLICT (cognito_sub) DO UPDATE SET
      tenant_id = EXCLUDED.tenant_id,
      email = EXCLUDED.email,
      display_name = EXCLUDED.display_name,
      status = EXCLUDED.status,
      updated_at = NOW()
    RETURNING id::text AS id`,
    [row.id, row.tenantId, row.cognitoSub, row.email, row.displayName],
  )) as Array<{ id: string }>;
  return saved[0]?.id ?? row.id;
}

@Injectable()
export class EligibilityQaSeeder {
  constructor(private readonly dataSource: DataSource, private readonly eligibility: EligibilityService) {}

  async seed(tenantSlug = 'eligibility-qa'): Promise<{ tenantId: string; userSub: string; crossTenantUserSub: string; visitIds: string[] }> {
    if (!this.eligibility.qaScenariosEnabled()) {
      throw new EligibilityError(
        'QA_MODE_DISABLED',
        'Eligibility QA seeding requires a non-production QA/demo/development/test environment, PAYER_PROVIDER=mock, and ELIGIBILITY_QA_MODE=true.',
        409,
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const tenantRepo = manager.getRepository(Tenant);
      let tenant = await tenantRepo.findOne({ where: { slug: tenantSlug } });
      if (!tenant) tenant = await tenantRepo.save(tenantRepo.create({ name: 'Eligibility QA', slug: tenantSlug, status: 'ACTIVE' }));
      await ensurePrismaTenantRow(manager, tenant);

      const roleRepo = manager.getRepository(Role);
      let role = await roleRepo.findOne({ where: { name: 'ELIGIBILITY_QA_ADMIN' } });
      if (!role) role = await roleRepo.save(roleRepo.create({ name: 'ELIGIBILITY_QA_ADMIN', isActive: true }));
      else if (!role.isActive) {
        role.isActive = true;
        role = await roleRepo.save(role);
      }
      for (const name of PERMISSIONS) {
        const permissionRepo = manager.getRepository(Permission);
        let permission = await permissionRepo.findOne({ where: { name } });
        if (!permission) permission = await permissionRepo.save(permissionRepo.create({ name, description: `Eligibility permission: ${name}` }));
        const mappingRepo = manager.getRepository(RolePermission);
        const mapping = await mappingRepo.findOne({ where: { role: { id: role.id }, permission: { id: permission.id } }, relations: { role: true, permission: true } });
        if (!mapping) await mappingRepo.save(mappingRepo.create({ role, permission }));
      }

      const userRepo = manager.getRepository(User);
      let user = await userRepo.findOne({ where: { cognitoSub: 'eligibility-qa-reviewer' } });
      if (!user) {
        user = await userRepo.save(userRepo.create({
          cognitoSub: 'eligibility-qa-reviewer', email: 'eligibility.qa@medexa.local',
          firstName: 'Eligibility', lastName: 'Reviewer', tenant, role, isActive: true,
        }));
      } else {
        Object.assign(user, {
          email: 'eligibility.qa@medexa.local', firstName: 'Eligibility', lastName: 'Reviewer',
          tenant, role, isActive: true,
        });
        user = await userRepo.save(user);
      }

      const checkedInByUserId = await ensureAppUserRow(manager, {
        id: user.id,
        tenantId: tenant.id,
        cognitoSub: user.cognitoSub,
        email: user.email,
        displayName: `${user.firstName} ${user.lastName}`.trim(),
      });

      const isolationSlug = `${tenantSlug}-isolation`;
      let isolationTenant = await tenantRepo.findOne({ where: { slug: isolationSlug } });
      if (!isolationTenant) {
        isolationTenant = await tenantRepo.save(tenantRepo.create({
          name: 'Eligibility QA Isolation', slug: isolationSlug, status: 'ACTIVE',
        }));
      }
      await ensurePrismaTenantRow(manager, isolationTenant);
      const crossTenantUserSub = 'eligibility-qa-isolation-reviewer';
      let isolationUser = await userRepo.findOne({ where: { cognitoSub: crossTenantUserSub } });
      if (!isolationUser) {
        isolationUser = userRepo.create({
          cognitoSub: crossTenantUserSub, email: 'eligibility.qa.isolation@medexa.local',
          firstName: 'Eligibility', lastName: 'Isolation Reviewer', tenant: isolationTenant,
          role, isActive: true,
        });
      } else {
        Object.assign(isolationUser, { tenant: isolationTenant, role, isActive: true });
      }
      await userRepo.save(isolationUser);

      const facilityRepo = manager.getRepository(Facility);
      let facility = await facilityRepo.findOne({ where: { tenantId: tenant.id, code: 'QA-FACILITY' } });
      if (!facility) facility = await facilityRepo.save(facilityRepo.create({ tenantId: tenant.id, code: 'QA-FACILITY', name: 'Medexa QA Facility', active: true }));

      const payerRepo = manager.getRepository(Payer);
      let payer = await payerRepo.findOne({ where: { payerCode: 'MOCK-QA' } });
      if (!payer) payer = await payerRepo.save(payerRepo.create({ payerCode: 'MOCK-QA', name: 'Mock QA Payer', active: true }));

      const visitIds: string[] = [];
      for (const scenario of ELIGIBILITY_QA_SCENARIOS) {
        const patientRepo = manager.getRepository(Patient);
        let patient = await patientRepo.findOne({ where: { tenantId: tenant.id, mrn: scenario.mrn } });
        if (!patient) {
          patient = patientRepo.create({
            tenantId: tenant.id, mrn: scenario.mrn,
            dateOfBirth: scenario.dateOfBirth, gender: 'Male', fhirPatientId: null,
          });
        }
        patient.emiratesId = scenario.emiratesId;
        patient.fullName = scenario.patientName;
        patient.dateOfBirth = scenario.dateOfBirth;
        patient.gender = scenario.gender;
        patient = await patientRepo.save(patient);

        const coverageRepo = manager.getRepository(Coverage);
        let coverage = await coverageRepo.findOne({ where: { tenantId: tenant.id, payerId: payer.id, memberIdHash: hashPhi(scenario.memberId) }, relations: { payer: true, patient: true } });
        const today = new Date();
        const { effectiveFrom, effectiveTo } = coveragePeriod(scenario.coverageWindow, today);
        if (!coverage) {
          coverage = coverageRepo.create({
            tenantId: tenant.id, patientId: patient.id, patient, payerId: payer.id, payer,
            planName: null, networkStatus: NetworkStatus.UNKNOWN, effectiveFrom: null, effectiveTo: null,
            deductibleAed: null, deductibleRemainingAed: null, referralRequired: null,
            status: 'ACTIVE', fhirCoverageId: null,
          });
          coverage.memberId = scenario.memberId;
          coverage.policyNumber = null;
        }
        Object.assign(coverage, {
          patientId: patient.id, patient, planName: `MEDEXA-QA-SCENARIO-${scenario.planMarker}`,
          networkStatus: NetworkStatus.IN_NETWORK,
          effectiveFrom,
          effectiveTo,
          deductibleAed: '1000.00',
          deductibleRemainingAed: '400.00',
          referralRequired: false,
          status: scenario.coverageStatus,
        });
        coverage.memberId = scenario.memberId;
        coverage.policyNumber = null;
        coverage = await coverageRepo.save(coverage);

        const visitRepo = manager.getRepository(Visit);
        const registeredOn = today.toISOString().slice(0, 10);
        let visit = await visitRepo.findOne({ where: { tenantId: tenant.id, patientId: patient.id, departmentKey: scenario.departmentKey, registeredOn } });
        if (!visit) visit = visitRepo.create({
          tenantId: tenant.id, patientId: patient.id, patient, coverageId: coverage.id, coverage,
          facilityId: facility.code, department: scenario.department, departmentKey: scenario.departmentKey,
          visitType: scenario.visitType,
          requestedCptCode: scenario.requestedCptCode, serviceDescription: scenario.serviceDescription,
          benefitCategory: scenario.benefitCategory, serviceContextSource: 'MANUAL',
          registeredOn, checkedInAt: new Date(), checkedInBy: checkedInByUserId,
          eligibilityState: persistVisitEligibilityState(EligibilityOutcome.PENDING) as EligibilityOutcome,
          eligibilityReference: null, bypassReason: null,
          bypassReconciledAt: null, closedAt: null,
        });
        Object.assign(visit, {
          patientId: patient.id,
          patient,
          coverageId: coverage.id,
          coverage,
          facilityId: facility.code,
          department: scenario.department,
          departmentKey: scenario.departmentKey,
          visitType: scenario.visitType,
          requestedCptCode: scenario.requestedCptCode,
          serviceDescription: scenario.serviceDescription,
          benefitCategory: scenario.benefitCategory,
          serviceContextSource: 'MANUAL',
          registeredOn,
          checkedInBy: checkedInByUserId,
          eligibilityState: persistVisitEligibilityState(EligibilityOutcome.PENDING) as EligibilityOutcome,
          eligibilityReference: null,
          bypassReason: null,
          bypassReconciledAt: null,
          closedAt: null,
        });
        visit = await visitRepo.save(visit);
        await manager.getRepository(EligibilityCheck).update(
          { tenantId: tenant.id, visitId: visit.id, isCurrent: true },
          { isCurrent: false },
        );
        await manager.getRepository(EligibilityBypass).update(
          { tenantId: tenant.id, visitId: visit.id, reconciledAt: IsNull() },
          {
            reconciledAt: new Date(),
            financialDisposition: 'RECONCILED',
            financialNote: 'Closed by idempotent Eligibility QA reseed.',
          },
        );
        await manager.getRepository(EligibilityReview).update(
          { tenantId: tenant.id, visitId: visit.id, status: 'OPEN' },
          {
            status: 'RESOLVED',
            decision: 'RESEEDED',
            explanation: 'Closed by idempotent Eligibility QA reseed.',
            resolvedAt: new Date(),
          },
        );
        visitIds.push(visit.id);
      }
      return { tenantId: tenant.id, userSub: user.cognitoSub, crossTenantUserSub, visitIds };
    });
  }
}

function coveragePeriod(
  window: 'ACTIVE' | 'EXPIRED',
  today: Date,
): { effectiveFrom: string; effectiveTo: string } {
  const start = new Date(today);
  const end = new Date(today);
  if (window === 'EXPIRED') {
    start.setUTCDate(start.getUTCDate() - 365);
    end.setUTCDate(end.getUTCDate() - 1);
  } else {
    start.setUTCDate(start.getUTCDate() - 30);
    end.setUTCDate(end.getUTCDate() + 30);
  }
  return {
    effectiveFrom: start.toISOString().slice(0, 10),
    effectiveTo: end.toISOString().slice(0, 10),
  };
}
