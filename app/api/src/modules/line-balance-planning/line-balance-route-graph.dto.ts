import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class DeriveRouteGraphDto {
  /** merge：只补齐缺失的阶段节点/相邻硬边，保留人工维护；replace：清空本任务图后重建 */
  @IsOptional() @IsIn(['merge', 'replace']) mode?: 'merge' | 'replace';
}

export class RouteNodeInputDto {
  /** 阶段号：与 `t_task_station.seq_no` 同口径 */
  @IsInt() @Min(0) @Max(9999) stage_no!: number;
  @IsString() @MinLength(1) @MaxLength(128) name!: string;
  @IsOptional() @IsBoolean() anchor?: boolean;
  @IsOptional() @IsString() @MaxLength(96) source_element_id?: string | null;
  @IsOptional() @IsString() @MaxLength(512) note?: string | null;
}

export class RouteNodePatchDto {
  @IsOptional() @IsInt() @Min(0) @Max(9999) stage_no?: number;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(128) name?: string;
  @IsOptional() @IsBoolean() anchor?: boolean;
  @IsOptional() @IsString() @MaxLength(96) source_element_id?: string | null;
  @IsOptional() @IsString() @MaxLength(512) note?: string | null;
}

export class RouteEdgeInputDto {
  @IsString() @MaxLength(36) from_node_id!: string;
  @IsString() @MaxLength(36) to_node_id!: string;
  @IsOptional() @IsIn(['hard', 'soft']) kind?: 'hard' | 'soft';
}
