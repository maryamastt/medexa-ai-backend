import { Module } from '@nestjs/common';
import { CognitoJwtVerifier } from './cognito.guard';

@Module({
  providers: [CognitoJwtVerifier],
  exports: [CognitoJwtVerifier],
})
export class IdentityModule {}
