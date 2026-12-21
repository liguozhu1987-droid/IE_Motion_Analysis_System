import { Module } from '@nestjs/common';
import { LineBalancePlanningController } from './line-balance-planning.controller';
import { LineBalancePlanningService } from './line-balance-planning.service';
import { LineBalanceRouteGraphController } from './line-balance-route-graph.controller';
import { LineBalanceRouteGraphService } from './line-balance-route-graph.service';

@Module({
  controllers: [LineBalancePlanningController, LineBalanceRouteGraphController],
  providers: [LineBalancePlanningService, LineBalanceRouteGraphService],
})
export class LineBalancePlanningModule {}
