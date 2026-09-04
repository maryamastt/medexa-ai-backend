import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { NetworkStatus } from '../../eligibility/eligibility.types';
import { Patient } from './patient.entity';
import { Payer } from './payer.entity';
import { decryptPhi, encryptPhi, hashPhi } from '../../../infrastructure/database/phi-crypto';

@Entity('coverage')
@Unique('uniq_coverage_tenant_payer_member_hash', ['tenantId', 'payerId', 'memberIdHash'])
@Index(['tenantId', 'patientId'])
export class Coverage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'patient_id', type: 'uuid' })
  patientId: string;

  @ManyToOne(() => Patient, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'patient_id' })
  patient: Patient;

  @Column({ name: 'payer_id', type: 'uuid' })
  payerId: string;

  @ManyToOne(() => Payer, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'payer_id' })
  payer: Payer;

  @Column({ name: 'member_id_enc', type: 'bytea' })
  private memberIdEncrypted: Buffer;

  @Column({ name: 'member_id_hash', type: 'text' })
  memberIdHash: string;

  get memberId(): string { return decryptPhi(this.memberIdEncrypted) ?? ''; }
  set memberId(value: string) {
    this.memberIdEncrypted = encryptPhi(value) ?? Buffer.alloc(0);
    this.memberIdHash = hashPhi(value);
  }

  @Column({ name: 'policy_number_enc', type: 'bytea', nullable: true })
  private policyNumberEncrypted: Buffer | null;

  get policyNumber(): string | null { return decryptPhi(this.policyNumberEncrypted); }
  set policyNumber(value: string | null) { this.policyNumberEncrypted = encryptPhi(value); }

  @Column({ name: 'plan_name', type: 'text', nullable: true })
  planName: string | null;

  @Column({ name: 'network_status', length: 32, default: NetworkStatus.UNKNOWN })
  networkStatus: NetworkStatus;

  @Column({ name: 'effective_from', type: 'date', nullable: true })
  effectiveFrom: string | null;

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo: string | null;

  @Column({ name: 'deductible_aed', type: 'numeric', precision: 12, scale: 2, nullable: true })
  deductibleAed: string | null;

  @Column({ name: 'deductible_remaining_aed', type: 'numeric', precision: 12, scale: 2, nullable: true })
  deductibleRemainingAed: string | null;

  @Column({ name: 'referral_required', type: 'boolean', nullable: true })
  referralRequired: boolean | null;

  @Column({ length: 32, default: 'UNKNOWN' })
  status: string;

  @Column({ name: 'fhir_coverage_id', type: 'text', nullable: true })
  fhirCoverageId: string | null;

  @Column({ name: 'created_by', type: 'varchar', length: 128 })
  createdBy: string;

  @Column({ name: 'updated_by', type: 'varchar', length: 128 })
  updatedBy: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
