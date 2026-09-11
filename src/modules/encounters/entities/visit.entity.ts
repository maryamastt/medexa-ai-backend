import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { EligibilityOutcome, VisitType } from '../../eligibility/eligibility.types';
import { Coverage } from './coverage.entity';
import { Patient } from './patient.entity';

@Entity('visit')
@Index('visit_tenant_pat_dept_day', ['tenantId', 'patientId', 'departmentKey', 'registeredOn'])
@Index(['tenantId', 'eligibilityState', 'registeredOn'])
export class Visit {
  // Prisma schema owns the table; there is no DB DEFAULT on id, so do not use
  // PrimaryGeneratedColumn (TypeORM would omit id from INSERT).
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'patient_id', type: 'uuid' })
  patientId: string;

  @ManyToOne(() => Patient, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'patient_id' })
  patient: Patient;

  @Column({ name: 'coverage_id', type: 'uuid', nullable: true })
  coverageId: string | null;

  @ManyToOne(() => Coverage, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'coverage_id' })
  coverage: Coverage | null;

  @Column({ name: 'facility_id', type: 'text' })
  facilityId: string;

  @Column({ type: 'text' })
  department: string;

  @Column({ name: 'department_key', length: 128 })
  departmentKey: string;

  @Column({ name: 'visit_type', length: 32 })
  visitType: VisitType;

  @Column({ name: 'requested_cpt_code', length: 32, default: '' })
  requestedCptCode: string;

  @Column({ name: 'service_description', length: 600, default: '' })
  serviceDescription: string;

  @Column({ name: 'benefit_category', length: 128, default: '' })
  benefitCategory: string;

  @Column({ name: 'service_context_source', length: 32, default: 'MANUAL' })
  serviceContextSource: string;

  @Column({ name: 'registered_on', type: 'date' })
  registeredOn: string;

  @Column({ name: 'checked_in_at', type: 'timestamptz' })
  checkedInAt: Date;

  @Column({ name: 'checked_in_by', type: 'uuid' })
  checkedInBy: string;

  @Column({ name: 'eligibility_state', length: 32, default: 'Pending' })
  eligibilityState: EligibilityOutcome;

  @Column({ name: 'eligibility_reference', type: 'varchar', length: 128, nullable: true })
  eligibilityReference: string | null;

  @Column({ name: 'bypass_reason', type: 'text', nullable: true })
  bypassReason: string | null;

  @Column({ name: 'bypass_reconciled_at', type: 'timestamptz', nullable: true })
  bypassReconciledAt: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt: Date | null;

  // Prisma audit columns are NOT NULL; always set in VisitService.create.
  @Column({ name: 'created_by', type: 'varchar', length: 128 })
  createdBy: string;

  @Column({ name: 'updated_by', type: 'varchar', length: 128 })
  updatedBy: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
