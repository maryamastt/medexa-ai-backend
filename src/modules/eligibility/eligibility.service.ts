import { Injectable } from '@nestjs/common';

@Injectable()
export class EligibilityService {
  status() {
    return {
      module: 'eligibility',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
