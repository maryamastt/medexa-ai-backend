import { Injectable } from '@nestjs/common';

@Injectable()
export class DocumentsService {
  status() {
    return {
      module: 'documents',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
