import { Injectable } from '@nestjs/common';

@Injectable()
export class DenialsService {
  status() {
    return {
      module: 'denials',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
