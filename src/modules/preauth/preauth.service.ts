import { Injectable } from '@nestjs/common';

@Injectable()
export class PreauthService {
  status() {
    return {
      module: 'preauth',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
