import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('payer')
export class Payer {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'payer_code', type: 'text', unique: true })
  payerCode: string;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'varchar', length: 32, default: 'INSURER' })
  type: string;

  @Column({ default: true })
  active: boolean;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
