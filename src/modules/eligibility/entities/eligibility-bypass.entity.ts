import { Column, CreateDateColumn, Entity, Index, JoinColumn, OneToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { EligibilityCheck } from './eligibility-check.entity';

@Entity('eligibility_bypass')
@Index(['tenantId', 'visitId', 'reconciledAt'])
export class EligibilityBypass {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'visit_id', type: 'uuid' }) visitId: string;
  @Column({ name: 'bypass_check_id', type: 'uuid', unique: true }) bypassCheckId: string;
  @OneToOne(() => EligibilityCheck, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'bypass_check_id' }) bypassCheck: EligibilityCheck;
  @Column({ type: 'text' }) justification: string;
  @Column({ name: 'authorized_by', type: 'uuid' }) authorizedBy: string;
  @CreateDateColumn({ name: 'bypassed_at' }) bypassedAt: Date;
  @Column({ name: 'reconciled_at', type: 'timestamptz', nullable: true }) reconciledAt: Date | null;
  @Column({ name: 'reconciliation_check_id', type: 'uuid', nullable: true }) reconciliationCheckId: string | null;
  @Column({ name: 'financial_disposition', length: 32, default: '' }) financialDisposition: string;
  @Column({ name: 'financial_note', type: 'text', default: '' }) financialNote: string;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt: Date;
}
