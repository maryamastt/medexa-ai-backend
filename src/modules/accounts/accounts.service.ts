import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Role } from './entities/role.entity';
import { Tenant } from './entities/tenant.entity';
import { User } from './entities/user.entity';
import { Permission } from './entities/permission.entity';
import { RolePermission } from './entities/role-permission.entity';

@Injectable()
export class AccountsService {

  constructor(

    @InjectRepository(User)
    private readonly userRepository: Repository<User>,

    @InjectRepository(Tenant)
    private readonly tenantRepository: Repository<Tenant>,

    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,

    @InjectRepository(Permission)
private readonly permissionRepository: Repository<Permission>,

@InjectRepository(RolePermission)
private readonly rolePermissionRepository: Repository<RolePermission>,

  ){}


  async createTenant(
    data: Partial<Tenant>,
  ){

    const tenant =
      this.tenantRepository.create(data);

    return this.tenantRepository.save(tenant);

  }


  async findTenantBySlug(
    slug:string,
  ){

    return this.tenantRepository.findOne({
      where:{
        slug,
      },
    });

  }


  async status(){

    const users =
      await this.userRepository.count();

    return {
      module:'accounts',
      status:'active',
      users,
    };
  }


  async findByCognitoSub(
  cognitoSub:string,
){

  const user =
  await this.userRepository.findOne({
    where:{
      cognitoSub,
    },
    relations:{
      tenant:true,
      role:{
        permissions:{
          permission:true,
        },
      },
    },
  });


  if(!user || !user.isActive){
    return null;
  }

  return {
  id:user.id,
  email:user.email,
  firstName:user.firstName,
  lastName:user.lastName,

  tenant:{
    id:user.tenant.id,
    name:user.tenant.name,
    slug:user.tenant.slug,
  },

  role:{
    id:user.role?.id,
    name:user.role?.name,
  },

  permissions:
    user.role?.permissions?.map(
      rp => rp.permission.name
    ) || [],
};


}


async createUser(
  data: Partial<User> & {
    tenantId:string;
    roleId:string;
  },
){

  const tenant =
    await this.tenantRepository.findOne({
      where:{
        id:data.tenantId,
      },
    });


  if(!tenant){
    throw new Error('Tenant not found');
  }


  const role =
    await this.roleRepository.findOne({
      where:{
        id:data.roleId,
      },
    });


  if(!role){
    throw new Error('Role not found');
  }


  const user =
    this.userRepository.create({
      cognitoSub:data.cognitoSub,
      email:data.email,
      firstName:data.firstName,
      lastName:data.lastName,
      tenant,
      role,
    });


  return this.userRepository.save(user);

}


async getTenants(){

  return this.tenantRepository.find();

}

async createRole(
 data:Partial<Role>,
){

 const role =
   this.roleRepository.create(data);

 return this.roleRepository.save(role);

}

async createPermission(
  data:Partial<Permission>,
){

  const permission =
    this.permissionRepository.create(data);

  return this.permissionRepository.save(permission);

}


async getPermissions(){

  return this.permissionRepository.find();

}

async getUsers(){

  const users =
    await this.userRepository.find({
      relations:{
        tenant:true,
        role:true,
      },
    });


  return users.map(user=>({

    id:user.id,

    email:user.email,

    name:
      `${user.firstName} ${user.lastName}`,

    tenant:
      user.tenant?.name || null,

    role:
      user.role?.name || null,

    isActive:
      user.isActive,

    createdAt:
      user.createdAt,

  }));

}



async getUserById(
  id:string,
){

  const user =
    await this.userRepository.findOne({
      where:{
        id,
      },
      relations:{
        tenant:true,
        role:true,
      },
    });


  if(!user){
    throw new Error('User not found');
  }


  return {

    id:user.id,

    email:user.email,

    name:
      `${user.firstName} ${user.lastName}`,

    tenant:
      user.tenant?.name || null,

    role:
      user.role?.name || null,

    isActive:
      user.isActive,

    createdAt:
      user.createdAt,

  };

}



async updateUser(
  id:string,
  data:Partial<User>,
){

  await this.userRepository.update(
    id,
    data,
  );


  return this.getUserById(id);

}



async updateUserStatus(
  id:string,
  isActive:boolean,
){

  await this.userRepository.update(
    id,
    {
      isActive,
    },
  );


  return this.getUserById(id);

}

async assignPermissionToRole(
  roleId:string,
  permissionId:string,
){

  const role =
    await this.roleRepository.findOne({
      where:{
        id:roleId,
      },
    });


  if(!role){
    throw new Error('Role not found');
  }


  const permission =
    await this.permissionRepository.findOne({
      where:{
        id:permissionId,
      },
    });


  if(!permission){
    throw new Error('Permission not found');
  }


  const mapping =
    this.rolePermissionRepository.create({
      role,
      permission,
    });


  return this.rolePermissionRepository.save(mapping);

}

}
