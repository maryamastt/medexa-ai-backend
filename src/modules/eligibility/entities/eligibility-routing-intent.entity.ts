import { Column, CreateDateColumn, Entity, Index, JoinColumn, OneToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { EligibilityCheck } from './eligibility-check.entity';

@Entity('eligibility_routing_intent')
@Index(['tenantId', 'visitId'])
export class EligibilityRoutingIntent {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'visit_id', type: 'uuid' }) visitId: string;
  @Column({ name: 'eligibility_check_id', type: 'uuid', unique: true }) eligibilityCheckId: string;
  @OneToOne(() => EligibilityCheck, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'eligibility_check_id' }) eligibilityCheck: EligibilityCheck;
  @Column({ length: 32 }) route: string;
  @Column({ length: 32 }) status: string;
  @Column({ type: 'text', default: '' }) reason: string;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) metadata: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt: Date;
}
