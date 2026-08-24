import {
  Column,
  Entity,
  PrimaryGeneratedColumn,
  OneToMany,
} from 'typeorm';

import { User } from './user.entity';
import { RolePermission } from './role-permission.entity';


@Entity('roles')
export class Role {

  @PrimaryGeneratedColumn('uuid')
  id:string;


  @Column({
    unique:true,
  })
  name:string;


  @Column({
    default:true,
  })
  isActive:boolean;


  @OneToMany(
    ()=>User,
    user=>user.role,
  )
  users:User[];

 @OneToMany(
 ()=>RolePermission,
 rp=>rp.role,
 {
   eager:true,
 }
)
permissions: RolePermission[];

}
