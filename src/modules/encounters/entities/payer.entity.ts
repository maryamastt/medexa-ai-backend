import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

@Entity('payer')
export class Payer {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'payer_code', type: 'text', unique: true })
  payerCode: string;

  @Column({ type: 'text' })
  name: string;

  @Column({ default: true })
  active: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
