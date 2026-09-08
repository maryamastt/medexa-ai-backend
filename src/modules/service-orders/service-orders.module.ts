import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { InfrastructureModule } from '../../infrastructure/infrastructure.module';
import { ServiceOrdersController } from './service-orders.controller';
import { ServiceOrdersService } from './service-orders.service';
import { TimeBasedCptService } from './services/time-based-cpt.service';
import { TimeBasedUnitsService } from './services/time-based-units.service';

@Module({
  imports: [InfrastructureModule, CommonModule],
  controllers: [ServiceOrdersController],
  providers: [ServiceOrdersService, TimeBasedCptService, TimeBasedUnitsService],
  exports: [ServiceOrdersService, TimeBasedCptService, TimeBasedUnitsService],
})
export class ServiceOrdersModule {}
