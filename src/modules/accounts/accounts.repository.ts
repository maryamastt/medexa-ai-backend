import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { User } from './entities/user.entity';
import { Tenant } from './entities/tenant.entity';


@Injectable()
export class AccountsRepository {

  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,

    @InjectRepository(Tenant)
    private readonly tenants: Repository<Tenant>,
  ) {}


  findUserByCognitoSub(
    cognitoSub:string,
  ){
    return this.users.findOne({
      where:{
        cognitoSub,
      },
    });
  }


  createUser(data:Partial<User>){

    const user =
      this.users.create(data);

    return this.users.save(user);
  }


  createTenant(data:Partial<Tenant>){

    const tenant =
      this.tenants.create(data);

    return this.tenants.save(tenant);
  }

}
