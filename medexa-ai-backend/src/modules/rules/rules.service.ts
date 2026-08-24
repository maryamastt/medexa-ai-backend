import { Injectable } from '@nestjs/common';

@Injectable()
export class RulesService {
  status() {
    return {
      module: 'rules',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
