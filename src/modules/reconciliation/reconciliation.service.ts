import { Injectable } from '@nestjs/common';

@Injectable()
export class ReconciliationService {
  status() {
    return {
      module: 'reconciliation',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
