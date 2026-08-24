import { IsEmail, IsString, IsUUID } from 'class-validator';


export class CreateUserDto {

  @IsString()
  cognitoSub: string;


  @IsEmail()
  email: string;


  @IsString()
  firstName: string;


  @IsString()
  lastName: string;


  @IsUUID()
  tenantId: string;

  @IsString()
roleId:string;

}
