import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('eligibility_review')
@Index(['tenantId', 'status', 'priority'])
export class EligibilityReview {
  @PrimaryColumn('uuid') id: string;
  @Column({ name: 'tenant_id', type: 'uuid' }) tenantId: string;
  @Column({ name: 'visit_id', type: 'uuid' }) visitId: string;
  @Column({ name: 'eligibility_check_id', type: 'uuid' }) eligibilityCheckId: string;
  @Column({ type: 'text' }) reason: string;
  @Column({ length: 16, default: 'NORMAL' }) priority: string;
  @Column({ length: 16, default: 'OPEN' }) status: string;
  @Column({ name: 'reviewer_id', type: 'uuid', nullable: true }) reviewerId: string | null;
  @Column({ length: 32, default: '' }) decision: string;
  @Column({ type: 'text', default: '' }) explanation: string;
  @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true }) resolvedAt: Date | null;
  @Column({ name: 'created_by', type: 'varchar', length: 128 }) createdBy: string;
  @Column({ name: 'updated_by', type: 'varchar', length: 128 }) updatedBy: string;
  @Column({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @Column({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}
