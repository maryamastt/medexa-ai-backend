import { Injectable } from '@nestjs/common';

@Injectable()
export class AgentsService {
  status() {
    return {
      module: 'agents',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
