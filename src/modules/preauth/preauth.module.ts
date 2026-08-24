import { Module } from '@nestjs/common';
import { PreauthController } from './preauth.controller';
import { PreauthService } from './preauth.service';
import { PreauthAgent } from './services/preauth-agent';

@Module({
  controllers: [PreauthController],
  providers: [PreauthService, PreauthAgent],
  exports: [PreauthService, PreauthAgent],
})
export class PreauthModule {}
