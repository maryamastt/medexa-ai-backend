import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  ManyToOne,
} from 'typeorm';

import { Tenant } from './tenant.entity';
import { Role } from './role.entity';


@Entity('users')
export class User {

  @PrimaryGeneratedColumn('uuid')
  id:string;


  @Column({
    unique:true,
    nullable:false,
  })
  cognitoSub:string;


  @Column({
    unique:true,
  })
  email:string;


  @Column()
  firstName:string;


  @Column()
  lastName:string;


  @ManyToOne(
    ()=>Tenant,
    {
      eager:true,
    }
  )
  tenant:Tenant;

  @ManyToOne(
  ()=>Role,
  {
    eager:true,
    nullable:true,
  }
)
role: Role;


  @Column({
    default:true,
  })
  isActive:boolean;


  @CreateDateColumn()
  createdAt:Date;


  @UpdateDateColumn()
  updatedAt:Date;

}
