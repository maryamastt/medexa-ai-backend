import { Column, Entity, Index, JoinColumn, OneToOne, PrimaryColumn } from 'typeorm';
import { EligibilityCheck } from './eligibility-check.entity';

@Entity('eligibility_bypass')
@Index(['tenantId', 'visitId', 'reconciledAt'])
export class EligibilityBypass {
  @PrimaryColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'visit_id', type: 'uuid' }) visitId: string;
  @Column({ name: 'bypass_check_id', type: 'uuid', unique: true }) bypassCheckId: string;
  @OneToOne(() => EligibilityCheck, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'bypass_check_id' }) bypassCheck: EligibilityCheck;
  @Column({ type: 'text' }) justification: string;
  @Column({ name: 'authorized_by_id', type: 'uuid' }) authorizedBy: string;
  @Column({ name: 'bypassed_at', type: 'timestamptz' }) bypassedAt: Date;
  @Column({ name: 'reconciled_at', type: 'timestamptz', nullable: true }) reconciledAt: Date | null;
  @Column({ name: 'reconciliation_check_id', type: 'uuid', nullable: true }) reconciliationCheckId: string | null;
  @Column({ name: 'financial_disposition', length: 32, default: '' }) financialDisposition: string;
  @Column({ name: 'financial_note', type: 'text', default: '' }) financialNote: string;
  @Column({ name: 'created_by', type: 'varchar', length: 128 }) createdBy: string;
  @Column({ name: 'updated_by', type: 'varchar', length: 128 }) updatedBy: string;
  @Column({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @Column({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}
