import { Injectable } from '@nestjs/common';

@Injectable()
export class AccountsService {
  status() {
    return {
      module: 'accounts',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
