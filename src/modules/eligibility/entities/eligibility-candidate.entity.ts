import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { EligibilityCheck } from './eligibility-check.entity';

@Entity('eligibility_candidate')
@Index(['tenantId', 'eligibilityCheckId'])
export class EligibilityCandidate {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'eligibility_check_id', type: 'uuid' }) eligibilityCheckId: string;
  @ManyToOne(() => EligibilityCheck, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'eligibility_check_id' }) eligibilityCheck: EligibilityCheck;
  @Column({ length: 128 }) reference: string;
  @Column({ length: 255 }) label: string;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) metadata: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt: Date;
}
