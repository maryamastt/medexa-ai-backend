import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ClaimSubmissionService } from './claim-submission.service';

@ApiTags('claim-submission')
@Controller('claim-submission')
export class ClaimSubmissionController {
  constructor(private readonly service: ClaimSubmissionService) {}

  @Get('status')
  status() {
    return this.service.status();
  }
}
