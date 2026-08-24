import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Role } from './entities/role.entity';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { Permission } from './entities/permission.entity';
import { RolePermission } from './entities/role-permission.entity';
import { User } from './entities/user.entity';
import { Tenant } from './entities/tenant.entity';

import { AccountsRepository } from './accounts.repository';


@Module({

 imports:[
   TypeOrmModule.forFeature([
     User,
     Tenant,
     Role,
     Permission,
    RolePermission,
   ]),
 ],

 controllers:[
   AccountsController,
 ],

 providers:[
   AccountsService,
   AccountsRepository,
 ],

 exports:[
   AccountsService,
 ],

})

export class AccountsModule {}
