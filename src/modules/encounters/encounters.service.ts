import { Injectable } from '@nestjs/common';

@Injectable()
export class EncountersService {
  status() {
    return {
      module: 'encounters',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
