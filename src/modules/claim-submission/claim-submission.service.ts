import { Injectable } from '@nestjs/common';

@Injectable()
export class ClaimSubmissionService {
  status() {
    return {
      module: 'claim-submission',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
