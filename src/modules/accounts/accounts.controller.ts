import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Patch,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CreateRoleDto } from './dto/role.dto';
import { CreateUserDto } from './dto/user.dto';
import { CreateTenantDto } from './dto/tenant.dto';
import { AccountsService } from './accounts.service';
import { CreatePermissionDto } from './dto/permission.dto';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Audit } from '../../common/decorators/audit.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { UpdateUserDto } from './dto/update-user.dto';


@ApiTags('accounts')
@Controller('accounts')
export class AccountsController {

  constructor(
    private readonly service: AccountsService,
  ) {}


  @Get('status')
  status(){
    return this.service.status();
  }

  @Public()
  @Get('by-email')
  async getByEmail(@Query('email') email: string) {
    if (!email) {
      throw new BadRequestException('Email query parameter is required');
    }
    const account = await this.service.findByEmail(email);
    if (!account) {
      throw new NotFoundException('Account not found');
    }
    return account;
  }


  @Post('tenants')
  async createTenant(
    @Body() body: CreateTenantDto,
  ){

    return this.service.createTenant(
      body,
    );

  }


  @Post('users')
  async createUser(
    @Body() body: CreateUserDto,
  ){

    return this.service.createUser(
      body,
    );

  }

    @Post('roles')
  async createRole(
    @Body() body: CreateRoleDto,
  ){

    return this.service.createRole(body);

  }



  @Get('profile/:cognitoSub')
  async profile(
    @Param('cognitoSub') cognitoSub:string,
  ){

    return this.service.findByCognitoSub(
      cognitoSub,
    );

  }

  @Get('tenants')
async getTenants(){

  return this.service.getTenants();

}

@Post('permissions')
async createPermission(
  @Body() body:CreatePermissionDto,
){

  return this.service.createPermission(body);

}

@Get('permissions')
async getPermissions(){

  return this.service.getPermissions();

}

@Post('roles/:roleId/permissions/:permissionId')
async assignPermission(
  @Param('roleId') roleId:string,
  @Param('permissionId') permissionId:string,
){

  return this.service.assignPermissionToRole(
    roleId,
    permissionId,
  );

}

@RequirePermission('VIEW_PATIENT')
@Audit('VIEW_PATIENT')
@Get('test/patient')
testPatient(){

 return {
   message:'Patient data allowed'
 };

}

@Get('me')
getMe(
  @CurrentUser() user:any,
){

  return user;

}

@Get('tenant-test')
tenantTest(
  @CurrentTenant() tenant:any,
){

  return {
    tenantId:tenant.id,
    tenantName:tenant.name,
  };

}
@RequirePermission('VIEW_USERS')
@Get('users')
async getUsers(){

  return this.service.getUsers();

}



@RequirePermission('VIEW_USERS')
@Get('users/:id')
async getUserById(
  @Param('id') id:string,
){

  return this.service.getUserById(id);

}


@RequirePermission('MANAGE_USERS')
@Patch('users/:id')
async updateUser(
  @Param('id') id:string,
  @Body() body:UpdateUserDto,
){

  return this.service.updateUser(
    id,
    body,
  );

}



@Patch('users/:id/status')
async updateStatus(
  @Param('id') id:string,
  @Body() body:{
    isActive:boolean
  },
){

  return this.service.updateUserStatus(
    id,
    body.isActive,
  );

}

}
