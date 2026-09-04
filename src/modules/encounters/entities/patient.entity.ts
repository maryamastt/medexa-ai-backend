import { Column, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { decryptPhi, encryptPhi, hashPhi } from '../../../infrastructure/database/phi-crypto';

@Entity('patient')
@Unique('uniq_patient_tenant_emirates_id_hash', ['tenantId', 'emiratesIdHash'])
@Index(['tenantId', 'mrn'])
export class Patient {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'emirates_id_enc', type: 'bytea' })
  private emiratesIdEncrypted: Buffer;

  @Column({ name: 'emirates_id_hash', type: 'text' })
  emiratesIdHash: string;

  get emiratesId(): string { return decryptPhi(this.emiratesIdEncrypted) ?? ''; }
  set emiratesId(value: string) {
    this.emiratesIdEncrypted = encryptPhi(value) ?? Buffer.alloc(0);
    this.emiratesIdHash = hashPhi(value);
  }

  @Column({ name: 'full_name_enc', type: 'bytea' })
  private fullNameEncrypted: Buffer;

  get fullName(): string { return decryptPhi(this.fullNameEncrypted) ?? ''; }
  set fullName(value: string) { this.fullNameEncrypted = encryptPhi(value) ?? Buffer.alloc(0); }

  @Column({ nullable: true, type: 'text' })
  mrn: string | null;

  @Column({ name: 'date_of_birth', type: 'date', nullable: true })
  dateOfBirth: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  gender: string | null;

  @Column({ name: 'fhir_patient_id', type: 'text', nullable: true })
  fhirPatientId: string | null;

  // Prisma patient columns required by the shared DB table.
  @Column({ type: 'varchar', length: 32 })
  source: string;

  @Column({ name: 'created_by', type: 'varchar', length: 128 })
  createdBy: string;

  @Column({ name: 'updated_by', type: 'varchar', length: 128 })
  updatedBy: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
