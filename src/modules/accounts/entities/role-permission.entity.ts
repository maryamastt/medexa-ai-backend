import {
  Entity,
  PrimaryGeneratedColumn,
  ManyToOne,
  Unique,
} from 'typeorm';

import { Role } from './role.entity';
import { Permission } from './permission.entity';


@Entity('role_permissions')
@Unique([
  'role',
  'permission',
])
export class RolePermission {

  @PrimaryGeneratedColumn('uuid')
  id:string;


  @ManyToOne(
    ()=>Role,
  )
  role:Role;


  @ManyToOne(
    ()=>Permission,
    {
      eager:true,
    }
  )
  permission:Permission;

}
