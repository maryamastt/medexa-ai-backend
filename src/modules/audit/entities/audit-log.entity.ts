import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';


@Entity('audit_logs')
export class AuditLog {


  @PrimaryGeneratedColumn('uuid')
  id:string;


  @Column()
  userId:string;


  @Column()
  tenantId:string;


  @Column()
  action:string;


  @Column()
  resource:string;


  @Column({
    type:'jsonb',
    nullable:true,
  })
  metadata:any;


  @CreateDateColumn()
  createdAt:Date;

}
