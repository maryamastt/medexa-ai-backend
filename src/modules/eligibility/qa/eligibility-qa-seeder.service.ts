import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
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
import { EligibilityOutcome, NetworkStatus, VisitType } from '../eligibility.types';
import { hashPhi } from '../../../infrastructure/database/phi-crypto';

export const ELIGIBILITY_QA_SCENARIOS = [
  { key: 'ELIGIBLE', planMarker: 'ELIGIBLE', mrn: 'QA-1', emiratesId: '784-1990-0000000-0', dateOfBirth: '1990-01-01' },
  { key: 'NOT_ELIGIBLE', planMarker: 'NOT-ELIGIBLE', mrn: 'QA-2', emiratesId: '784-1991-0000001-1', dateOfBirth: '1991-01-01' },
  { key: 'AMBIGUOUS', planMarker: 'AMBIGUOUS', mrn: 'QA-3', emiratesId: '784-1992-0000002-2', dateOfBirth: '1992-01-01' },
  { key: 'PENDING', planMarker: 'PENDING', mrn: 'QA-4', emiratesId: '784-1993-0000003-3', dateOfBirth: '1993-01-01' },
  { key: 'EMERGENCY_BYPASS', planMarker: 'EMERGENCY-BYPASS', mrn: 'QA-5', emiratesId: '784-1994-0000004-4', dateOfBirth: '1994-01-01' },
] as const;
const PERMISSIONS = ['eligibility:read', 'eligibility:run', 'eligibility:bypass'] as const;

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

      const isolationSlug = `${tenantSlug}-isolation`;
      let isolationTenant = await tenantRepo.findOne({ where: { slug: isolationSlug } });
      if (!isolationTenant) {
        isolationTenant = await tenantRepo.save(tenantRepo.create({
          name: 'Eligibility QA Isolation', slug: isolationSlug, status: 'ACTIVE',
        }));
      }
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
      for (let offset = 0; offset < ELIGIBILITY_QA_SCENARIOS.length; offset += 1) {
        const index = offset + 1;
        const scenario = ELIGIBILITY_QA_SCENARIOS[offset];
        const patientRepo = manager.getRepository(Patient);
        let patient = await patientRepo.findOne({ where: { tenantId: tenant.id, mrn: scenario.mrn } });
        if (!patient) {
          patient = patientRepo.create({
            tenantId: tenant.id, mrn: scenario.mrn,
            dateOfBirth: scenario.dateOfBirth, gender: 'Male', fhirPatientId: null,
          });
        }
        patient.emiratesId = scenario.emiratesId;
        patient.fullName = `Synthetic Eligibility Patient ${index}`;
        patient.dateOfBirth = scenario.dateOfBirth;
        patient = await patientRepo.save(patient);

        const coverageRepo = manager.getRepository(Coverage);
        let coverage = await coverageRepo.findOne({ where: { tenantId: tenant.id, payerId: payer.id, memberIdHash: hashPhi(`QA-MEMBER-${index}`) }, relations: { payer: true, patient: true } });
        const today = new Date();
        const start = new Date(today); start.setUTCDate(start.getUTCDate() - 30);
        const end = new Date(today); end.setUTCDate(end.getUTCDate() + 30);
        if (!coverage) {
          coverage = coverageRepo.create({
            tenantId: tenant.id, patientId: patient.id, patient, payerId: payer.id, payer,
            planName: null, networkStatus: NetworkStatus.UNKNOWN, effectiveFrom: null, effectiveTo: null,
            deductibleAed: null, deductibleRemainingAed: null, referralRequired: null,
            status: 'ACTIVE', fhirCoverageId: null,
          });
          coverage.memberId = `QA-MEMBER-${index}`;
          coverage.policyNumber = null;
        }
        Object.assign(coverage, {
          patientId: patient.id, patient, planName: `MEDEXA-QA-SCENARIO-${scenario.planMarker}`,
          effectiveFrom: start.toISOString().slice(0, 10), effectiveTo: end.toISOString().slice(0, 10), status: 'ACTIVE',
        });
        coverage = await coverageRepo.save(coverage);

        const visitRepo = manager.getRepository(Visit);
        let visit = await visitRepo.findOne({ where: { tenantId: tenant.id, patientId: patient.id, departmentKey: `qa-${index}`, registeredOn: today.toISOString().slice(0, 10) } });
        if (!visit) visit = visitRepo.create({
          tenantId: tenant.id, patientId: patient.id, patient, coverageId: coverage.id, coverage,
          facilityId: facility.code, department: `QA ${index}`, departmentKey: `qa-${index}`,
          visitType: scenario.key === 'EMERGENCY_BYPASS' ? VisitType.EMERGENCY : VisitType.SCHEDULED,
          requestedCptCode: '99213', serviceDescription: 'Synthetic QA visit',
          benefitCategory: 'Evaluation and Management', serviceContextSource: 'MANUAL',
          registeredOn: today.toISOString().slice(0, 10), checkedInAt: new Date(), checkedInBy: user.id,
          eligibilityState: EligibilityOutcome.PENDING, eligibilityReference: null, bypassReason: null,
          bypassReconciledAt: null, closedAt: null,
        });
        visit.coverageId = coverage.id;
        visit.coverage = coverage;
        visit.visitType = scenario.key === 'EMERGENCY_BYPASS' ? VisitType.EMERGENCY : VisitType.SCHEDULED;
        visit = await visitRepo.save(visit);
        visitIds.push(visit.id);
      }
      return { tenantId: tenant.id, userSub: user.cognitoSub, crossTenantUserSub, visitIds };
    });
  }
}
