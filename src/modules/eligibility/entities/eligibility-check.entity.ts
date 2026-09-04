import {
  Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn,
  Unique,
} from 'typeorm';
import { Coverage } from '../../encounters/entities/coverage.entity';
import { Visit } from '../../encounters/entities/visit.entity';
import { EligibilityOutcome, EligibilityProcessingStatus, EligibilityScoreFactor, NetworkStatus } from '../eligibility.types';

@Entity('eligibility_check')
@Unique('uniq_eligibility_visit_idempotency', ['visitId', 'idempotencyKey'])
@Index(['tenantId', 'visitId', 'isCurrent', 'createdAt'])
export class EligibilityCheck {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'visit_id', type: 'uuid' })
  visitId: string;

  @ManyToOne(() => Visit, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'visit_id' })
  visit: Visit;

  @Column({ name: 'coverage_id', type: 'uuid', nullable: true })
  coverageId: string | null;

  @ManyToOne(() => Coverage, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'coverage_id' })
  coverage: Coverage | null;

  @Column({ name: 'case_id', type: 'uuid', nullable: true })
  caseId: string | null;

  @Column({ type: 'text' })
  department: string;

  @Column({ length: 32 })
  outcome: EligibilityOutcome;

  @Column({ length: 32, default: EligibilityProcessingStatus.DRAFT })
  status: EligibilityProcessingStatus;

  @Column({ name: 'verification_method', type: 'text' })
  verificationMethod: string;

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

  @Column({ name: 'auth_required', type: 'boolean', nullable: true })
  authRequired: boolean | null;

  @Column({ name: 'uncertain_fields', type: 'jsonb', default: () => "'[]'::jsonb" })
  uncertainFields: string[];

  @Column({ name: 'confidence_score', type: 'double precision', default: 0 })
  confidenceScore: number;

  @Column({ name: 'missing_information', type: 'jsonb', default: () => "'[]'::jsonb" })
  missingInformation: string[];

  @Column({ type: 'text', default: '' })
  explanation: string;

  @Column({ name: 'payer_stated_reason', type: 'text', default: '' })
  payerStatedReason: string;

  @Column({ length: 32, default: 'RULES_ONLY' })
  source: string;

  @Column({ name: 'readiness_score', type: 'int', default: 0 })
  readinessScore: number;

  @Column({ name: 'score_factors', type: 'jsonb', default: () => "'[]'::jsonb" })
  scoreFactors: EligibilityScoreFactor[];

  @Column({ type: 'text', default: '' })
  recommendation: string;

  @Column({ name: 'retry_metadata', type: 'jsonb', default: () => "'{}'::jsonb" })
  retryMetadata: Record<string, unknown>;

  @Column({ name: 'requested_cpt_code', length: 32, default: '' })
  requestedCptCode: string;

  @Column({ name: 'service_description', length: 600, default: '' })
  serviceDescription: string;

  @Column({ name: 'benefit_category', length: 128, default: '' })
  benefitCategory: string;

  @Column({ name: 'advisory_context', type: 'jsonb', default: () => "'{}'::jsonb" })
  advisoryContext: Record<string, unknown>;

  @Column({ name: 'fhir_request_projection', type: 'jsonb', default: () => "'{}'::jsonb" })
  fhirRequestProjection: Record<string, unknown>;

  @Column({ name: 'fhir_projection', type: 'jsonb', default: () => "'{}'::jsonb" })
  fhirProjection: Record<string, unknown>;

  @Column({ name: 'fhir_coverageeligibilityresponse_id', type: 'text', nullable: true })
  fhirCoverageEligibilityResponseId: string | null;

  @Column({ name: 'operation_id', type: 'uuid', nullable: true })
  operationId: string | null;

  @Column({ name: 'idempotency_key', type: 'varchar', length: 255, nullable: true })
  idempotencyKey: string | null;

  @Column({ name: 'is_current', default: true })
  isCurrent: boolean;

  @Column({ name: 'resolved_by_id', type: 'uuid', nullable: true })
  resolvedBy: string | null;

  @Column({ name: 'resolution_note', type: 'text', default: '' })
  resolutionNote: string;

  @Column({ name: 'requested_at', type: 'timestamptz', nullable: true })
  requestedAt: Date | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;

  @Column({ name: 'created_by', type: 'varchar', length: 128 })
  createdBy: string;

  @Column({ name: 'updated_by', type: 'varchar', length: 128 })
  updatedBy: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
