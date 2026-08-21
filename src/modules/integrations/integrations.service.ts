import { Injectable } from '@nestjs/common';

@Injectable()
export class IntegrationsService {
  status() {
    return {
      module: 'integrations',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
