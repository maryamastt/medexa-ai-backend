import { Injectable } from '@nestjs/common';

@Injectable()
export class AmbientListeningService {
  status() {
    return {
      module: 'ambient-listening',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
