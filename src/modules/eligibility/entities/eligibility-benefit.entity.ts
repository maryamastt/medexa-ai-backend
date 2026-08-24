import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { EligibilityCheck } from './eligibility-check.entity';

@Entity('eligibility_benefit')
@Index(['tenantId', 'eligibilityCheckId'])
export class EligibilityBenefit {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'eligibility_check_id', type: 'uuid' }) eligibilityCheckId: string;
  @ManyToOne(() => EligibilityCheck, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'eligibility_check_id' }) eligibilityCheck: EligibilityCheck;
  @Column({ type: 'text' }) category: string;
  @Column() covered: boolean;
  @Column({ name: 'copay_aed', type: 'numeric', precision: 12, scale: 2, nullable: true }) copayAed: string | null;
  @Column({ name: 'coinsurance_pct', type: 'numeric', precision: 5, scale: 2, nullable: true }) coinsurancePct: string | null;
  @Column({ name: 'limit_aed', type: 'numeric', precision: 12, scale: 2, nullable: true }) limitAed: string | null;
  @Column({ name: 'remaining_aed', type: 'numeric', precision: 12, scale: 2, nullable: true }) remainingAed: string | null;
  @Column({ type: 'text', nullable: true }) note: string | null;
  @Column({ name: 'source_reference', length: 255, default: '' }) sourceReference: string;
  @CreateDateColumn({ name: 'created_at' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt: Date;
}
