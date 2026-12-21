import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min,
  MinLength, ValidateNested,
} from 'class-validator';
import type { PlanTimeCategory, PlanWaitMode } from '../../entities/line-balance-plan-item.entity';

export class PlanOperatorInput {
  @IsOptional() @IsString() op_id?: string;
  @IsString() @Matches(/^OP\d{2,3}$/) op_code!: string;
  @IsInt() @Min(1) @Max(999) seq_no!: number;
  @IsOptional() @IsString() @MaxLength(64) label?: string | null;
}

export class PlanItemInput {
  @IsOptional() @IsString() @MaxLength(36) item_id?: string;
  @IsOptional() @IsString() @MaxLength(96) source_element_id?: string | null;
  @IsOptional() @IsString() @MaxLength(36) source_segment_id?: string | null;
  @IsOptional() @IsInt() source_seq?: number | null;
  @IsString() @MaxLength(160) description!: string;
  @IsString() @MaxLength(32) station_id!: string;
  @IsString() @MaxLength(16) op_code!: string;
  @IsOptional() @IsIn(['work', 'machine', 'walk', 'wait']) time_category?: PlanTimeCategory | null;
  @IsNumber() @Min(0) standard_time_s!: number;
  @IsString() @IsIn(['cycle', 'periodic']) activity_kind!: 'cycle' | 'periodic';
  @IsNumber() @Min(0.01) frequency_qty!: number;
  @IsString() @IsIn(['piece', 'cycle']) frequency_unit!: 'piece' | 'cycle';
  @IsInt() @Min(1) @Max(10000) station_order!: number;
  @IsInt() @Min(1) @Max(10000) op_order!: number;
  @IsOptional() @IsString() @MaxLength(36) parallel_group?: string | null;
  @IsOptional() @IsIn(['must_attend', 'free_to_leave']) wait_mode?: PlanWaitMode | null;
  @IsOptional() @IsString() @MaxLength(32) walk_from_station_id?: string | null;
  @IsOptional() @IsString() @MaxLength(32) walk_to_station_id?: string | null;
  @IsOptional() @IsBoolean() operator_required?: boolean;
}

export class SaveLineBalancePlanDto {
  @IsOptional() @IsString() @MaxLength(128) plan_name?: string;
  @IsOptional() @IsNumber() @Min(0.01) takt_s?: number | null;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => PlanOperatorInput)
  operators!: PlanOperatorInput[];
  @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => PlanItemInput)
  items!: PlanItemInput[];
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => PlanItemRemovalInput)
  removed_items?: PlanItemRemovalInput[];
}

export class PlanItemRemovalInput {
  @IsOptional() @IsString() @MaxLength(36) item_id?: string;
  @IsOptional() @IsString() @MaxLength(96) source_element_id?: string | null;
  @IsOptional() @IsString() @MaxLength(36) source_segment_id?: string | null;
  @IsOptional() @IsInt() source_seq?: number | null;
  @IsString() @MaxLength(160) description!: string;
  @IsString() @MaxLength(32) station_id!: string;
  @IsOptional() @IsString() @MaxLength(16) station_code_snapshot?: string;
  @IsOptional() @IsString() @MaxLength(64) station_name_snapshot?: string;
  @IsString() @MaxLength(16) op_code!: string;
  @IsOptional() @IsIn(['work', 'machine', 'walk', 'wait']) time_category?: PlanTimeCategory | null;
  @IsNumber() @Min(0) standard_time_s!: number;
  @IsOptional() @IsBoolean() source_derived?: boolean;
  @IsString() @MinLength(2) @MaxLength(512) @Matches(/\S/) reason!: string;
}

export class PlanItemRemovalHistoryQueryDto {
  @IsOptional() @IsString() @MaxLength(128) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10000) page?: number;
}

export class CreateLineBalancePlanDto {
  @IsOptional() @IsString() @MaxLength(128) plan_name?: string;
}

export class RejectLineBalancePlanDto {
  @IsString() @MaxLength(512) review_note!: string;
}

export class PlanDiffQueryDto {
  @IsString() @MaxLength(36) baseline!: string;
}

export class AiProposalRequestDto {
  /** 提案针对的基线版本；缺省取当前方案版本 */
  @IsOptional() @IsInt() @Min(1) baseline_version_no?: number;
  @IsOptional() @IsIn(['reduce_bottleneck', 'improve_smoothness', 'meet_takt', 'minimal_change'])
  intent?: 'reduce_bottleneck' | 'improve_smoothness' | 'meet_takt' | 'minimal_change';
  /** true：校验通过后落成新草稿；false 或缺省：只校验并留痕 */
  @IsOptional() @IsBoolean() apply?: boolean;
  /** true：人工丢弃该提案，只写审计不落草稿（前端评审面板的「丢弃」） */
  @IsOptional() @IsBoolean() discard?: boolean;
  /** 丢弃原因（可选，用于形成可追溯负样本） */
  @IsOptional() @IsString() @MaxLength(512) discard_reason?: string;
  /** 直接传入的提案（测试/人工粘贴）；缺省时走 LLM */
  @IsOptional() @IsObject() proposal?: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(64) model?: string;
  @IsOptional() @IsString() @MaxLength(32) prompt_version?: string;
  @IsOptional() @IsString() @MaxLength(64) proposal_hash?: string;
}
