import { Injectable } from '@nestjs/common';

@Injectable()
export class RagService {
  status() {
    return {
      module: 'rag',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
