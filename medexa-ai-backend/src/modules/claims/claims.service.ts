import { Injectable } from '@nestjs/common';

@Injectable()
export class ClaimsService {
  status() {
    return {
      module: 'claims',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
