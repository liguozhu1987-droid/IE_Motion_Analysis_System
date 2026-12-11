import { Module } from '@nestjs/common';
import { LineBalancePlanningController } from './line-balance-planning.controller';
import { LineBalancePlanningService } from './line-balance-planning.service';

@Module({
  controllers: [LineBalancePlanningController],
  providers: [LineBalancePlanningService],
})
export class LineBalancePlanningModule {}
