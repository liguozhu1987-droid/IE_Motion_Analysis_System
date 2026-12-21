-- =============================================================================
-- E 批：显式工艺路线优先图（路线节点 / 前置边 / 工位产能）+ 方案版本唯一兜底
--
-- 状态：**已授权并登记**（CLAUDE.md §1.2 白名单 2026-12-20 由 47 张扩为 50 张；
--       §1.5 步骤 4 登记本脚本）。执行本脚本属于生产迁移，需另行授权窗口。
-- 目标库：CN_AME（SQL Server 1433）
-- 新增对象（与 app/api/scripts/migrate.ts 的 DDL / MIGRATIONS / INDEXES
-- 及 src/entities/line-balance-{route-node,route-edge,station-capacity}.entity.ts
-- 严格对齐，改一处必须同步三处）：
--   t_line_balance_route_node       工序节点（显式优先图）
--   t_line_balance_route_edge       前置边（替代派生的方案依赖缓存）
--   t_line_balance_station_capacity 工位产能/设备/夹具约束
--   t_line_balance_plan_item.route_node_id  作业挂接路线节点
--   uq_line_balance_plan_version    t_line_balance_plan (tenant_id, task_id, version_no) 唯一索引
--
-- 约束：
--   1) 全量幂等：重复执行为空操作；UP / DOWN 成对，DOWN 可完整回滚 UP。
--   2) 不新增库、不跨库、不引用链接服务器；中文常量一律 N'' 前缀。
--   3) 版本唯一索引建前先自检重复数据，脏数据不阻断脚本，但会输出待清理清单。
--
-- 静态校验（含与 migrate.ts / 实体的逐列对照）：npm run ops:line-balance-route-graph-check
-- =============================================================================

-- >>> UP

-- 1) 工序节点：显式优先图的节点口径（stage_no / anchor / source_element_id）。
IF OBJECT_ID('t_line_balance_route_node','U') IS NULL
CREATE TABLE t_line_balance_route_node (
  node_id NVARCHAR(36) NOT NULL PRIMARY KEY,
  tenant_id NVARCHAR(32) NOT NULL,
  task_id NVARCHAR(32) NOT NULL,
  stage_no INT NOT NULL,
  name NVARCHAR(128) NOT NULL,
  anchor INT NOT NULL CONSTRAINT DF_line_balance_route_node_anchor DEFAULT 0,
  source_element_id NVARCHAR(96) NULL,
  note NVARCHAR(512) NULL,
  created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
  updated_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME());

-- 2) 前置边：from_node_id 必须先于 to_node_id；kind 预留 hard / soft。
IF OBJECT_ID('t_line_balance_route_edge','U') IS NULL
CREATE TABLE t_line_balance_route_edge (
  edge_id NVARCHAR(36) NOT NULL PRIMARY KEY,
  tenant_id NVARCHAR(32) NOT NULL,
  task_id NVARCHAR(32) NOT NULL,
  from_node_id NVARCHAR(36) NOT NULL,
  to_node_id NVARCHAR(36) NOT NULL,
  kind NVARCHAR(16) NOT NULL CONSTRAINT DF_line_balance_route_edge_kind DEFAULT N'hard',
  created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME());

-- 3) 工位产能/设备/夹具约束：资源层校验的落地口径。
IF OBJECT_ID('t_line_balance_station_capacity','U') IS NULL
CREATE TABLE t_line_balance_station_capacity (
  capacity_id NVARCHAR(36) NOT NULL PRIMARY KEY,
  tenant_id NVARCHAR(32) NOT NULL,
  task_id NVARCHAR(32) NOT NULL,
  station_id NVARCHAR(32) NOT NULL,
  device_code NVARCHAR(64) NULL,
  fixture_code NVARCHAR(64) NULL,
  capacity_qty DECIMAL(10,2) NULL,
  capacity_unit NVARCHAR(16) NULL,
  max_parallel_ops INT NULL,
  note NVARCHAR(512) NULL,
  created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
  updated_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME());

-- 4) 方案作业挂接路线节点（存量行保持 NULL，按 source_element_id 反查节点）。
IF COL_LENGTH('t_line_balance_plan_item','route_node_id') IS NULL
  ALTER TABLE t_line_balance_plan_item ADD route_node_id NVARCHAR(36) NULL;

-- 5) 版本号数据库级兜底：同一任务下版本号唯一（有重复数据时先输出清单，不建索引）。
IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = 'uq_line_balance_plan_version' AND object_id = OBJECT_ID('t_line_balance_plan','U')
)
AND NOT EXISTS (
  SELECT 1 FROM t_line_balance_plan
  GROUP BY tenant_id, task_id, version_no
  HAVING COUNT(*) > 1
)
  CREATE UNIQUE INDEX uq_line_balance_plan_version
    ON t_line_balance_plan (tenant_id, task_id, version_no);

-- 5.1) 重复版本自检：返回空集才允许上线唯一索引。
SELECT tenant_id, task_id, version_no, COUNT(*) AS duplicate_rows
FROM t_line_balance_plan
GROUP BY tenant_id, task_id, version_no
HAVING COUNT(*) > 1;

-- 6) 索引：按租户+任务读取优先图与产能约束。
IF OBJECT_ID('t_line_balance_route_node','U') IS NOT NULL
AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_line_balance_route_node_task')
  CREATE INDEX idx_line_balance_route_node_task ON t_line_balance_route_node (tenant_id, task_id, stage_no);

IF OBJECT_ID('t_line_balance_route_edge','U') IS NOT NULL
AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_line_balance_route_edge_task')
  CREATE INDEX idx_line_balance_route_edge_task ON t_line_balance_route_edge (tenant_id, task_id);

IF OBJECT_ID('t_line_balance_station_capacity','U') IS NOT NULL
AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_line_balance_station_capacity_station')
  CREATE INDEX idx_line_balance_station_capacity_station ON t_line_balance_station_capacity (tenant_id, task_id, station_id);

-- >>> DOWN

-- 回滚顺序与 UP 相反：先删索引/新列，再删新表。

IF EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = 'uq_line_balance_plan_version' AND object_id = OBJECT_ID('t_line_balance_plan','U')
)
  DROP INDEX uq_line_balance_plan_version ON t_line_balance_plan;

IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_line_balance_route_node_task')
  DROP INDEX idx_line_balance_route_node_task ON t_line_balance_route_node;

IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_line_balance_route_edge_task')
  DROP INDEX idx_line_balance_route_edge_task ON t_line_balance_route_edge;

IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_line_balance_station_capacity_station')
  DROP INDEX idx_line_balance_station_capacity_station ON t_line_balance_station_capacity;

IF COL_LENGTH('t_line_balance_plan_item','route_node_id') IS NOT NULL
  ALTER TABLE t_line_balance_plan_item DROP COLUMN route_node_id;

IF OBJECT_ID('t_line_balance_station_capacity','U') IS NOT NULL
  DROP TABLE t_line_balance_station_capacity;

IF OBJECT_ID('t_line_balance_route_edge','U') IS NOT NULL
  DROP TABLE t_line_balance_route_edge;

IF OBJECT_ID('t_line_balance_route_node','U') IS NOT NULL
  DROP TABLE t_line_balance_route_node;
