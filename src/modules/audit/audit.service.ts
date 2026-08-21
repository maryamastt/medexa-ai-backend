import { Injectable } from '@nestjs/common';

@Injectable()
export class AuditService {
  status() {
    return {
      module: 'audit',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
