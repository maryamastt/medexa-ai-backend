import {
  Column,
  Entity,
  PrimaryGeneratedColumn,
  OneToMany,
} from 'typeorm';

import { RolePermission } from './role-permission.entity';


@Entity('permissions')
export class Permission {

  @PrimaryGeneratedColumn('uuid')
  id:string;


  @Column({
    unique:true,
  })
  name:string;


  @Column({
    nullable:true,
  })
  description:string;


  @OneToMany(
  ()=>RolePermission,
  rp=>rp.permission,
)
rolePermissions: RolePermission[];

}
