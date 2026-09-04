import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, Unique } from 'typeorm';
import { EligibilityCheckResult, EligibilityCheckType } from '../eligibility.types';
import { EligibilityCheck } from './eligibility-check.entity';

@Entity('eligibility_check_item')
@Unique('uniq_eligibility_check_item_type', ['eligibilityCheckId', 'checkType'])
@Index(['tenantId', 'eligibilityCheckId'])
export class EligibilityCheckItem {
  @PrimaryColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'eligibility_check_id', type: 'uuid' }) eligibilityCheckId: string;
  @ManyToOne(() => EligibilityCheck, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'eligibility_check_id' }) eligibilityCheck: EligibilityCheck;
  @Column({ name: 'check_type', length: 64 }) checkType: EligibilityCheckType;
  @Column({ length: 32 }) result: EligibilityCheckResult;
  @Column({ name: 'rule_text', length: 255, default: '' }) ruleText: string;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) evidence: Record<string, unknown>;
  @Column({ name: 'failure_reason', type: 'text', default: '' }) failureReason: string;
  @Column({ name: 'created_by', type: 'varchar', length: 128 }) createdBy: string;
  @Column({ name: 'updated_by', type: 'varchar', length: 128 }) updatedBy: string;
  @Column({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @Column({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}
