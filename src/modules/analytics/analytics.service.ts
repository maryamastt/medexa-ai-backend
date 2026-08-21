import { Injectable } from '@nestjs/common';

@Injectable()
export class AnalyticsService {
  status() {
    return {
      module: 'analytics',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }
}
