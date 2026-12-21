import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { AuthUser } from '../../auth/auth-user.interface';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import {
  DeriveRouteGraphDto, RouteEdgeInputDto, RouteNodeInputDto, RouteNodePatchDto,
} from './line-balance-route-graph.dto';
import { LineBalanceRouteGraphService } from './line-balance-route-graph.service';

/** 显式工艺路线优先图的最小维护入口（节点/边增删改，不含画布 UI）。 */
@Controller('tasks/:taskId/line-balance-route-graph')
export class LineBalanceRouteGraphController {
  constructor(private readonly graph: LineBalanceRouteGraphService) {}

  @Get()
  @RequirePermission('element:read')
  detail(@Param('taskId') taskId: string, @CurrentUser() user: AuthUser) {
    return this.graph.detail(taskId, user);
  }

  @Post('derive')
  @RequirePermission('element:write')
  derive(
    @Param('taskId') taskId: string,
    @Body() body: DeriveRouteGraphDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.graph.derive(taskId, body, user);
  }

  @Post('nodes')
  @RequirePermission('element:write')
  createNode(
    @Param('taskId') taskId: string,
    @Body() body: RouteNodeInputDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.graph.createNode(taskId, body, user);
  }

  @Patch('nodes/:nodeId')
  @RequirePermission('element:write')
  updateNode(
    @Param('taskId') taskId: string,
    @Param('nodeId') nodeId: string,
    @Body() body: RouteNodePatchDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.graph.updateNode(taskId, nodeId, body, user);
  }

  @Delete('nodes/:nodeId')
  @RequirePermission('element:write')
  deleteNode(
    @Param('taskId') taskId: string,
    @Param('nodeId') nodeId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.graph.deleteNode(taskId, nodeId, user);
  }

  @Post('edges')
  @RequirePermission('element:write')
  createEdge(
    @Param('taskId') taskId: string,
    @Body() body: RouteEdgeInputDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.graph.createEdge(taskId, body, user);
  }

  @Delete('edges/:edgeId')
  @RequirePermission('element:write')
  deleteEdge(
    @Param('taskId') taskId: string,
    @Param('edgeId') edgeId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.graph.deleteEdge(taskId, edgeId, user);
  }
}
