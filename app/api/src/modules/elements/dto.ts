import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, MaxLength, Min, ValidateNested } from 'class-validator';

/**
 * 要素提交 DTO。
 * 设计口径：DTO 只把关「形状」（数组/数字/字符串），业务规则全部交给
 * validateSubmission 产出 V1/V2/V3 编码错误——与 MVP 前端契约逐字一致。
 * 每个字段都必须带装饰器：全局 ValidationPipe(whitelist:true) 会剥离无装饰器属性。
 */
export class ElementItemDto {
  @IsOptional() @IsNumber() seq?: number;
  @IsNumber() start_ms!: number;
  @IsNumber() dur_s!: number;
  @IsOptional() @IsIn(['person', 'machine']) actor_kind?: 'person' | 'machine';
  @IsOptional() @IsString() hand?: string;
  @IsOptional() @IsString() type?: string;
  @IsOptional() @IsString() desc?: string;
  @IsOptional() @IsString() va_class?: string;
  @IsOptional() @IsNumber() outlier_flag?: number;
  @IsOptional() @IsString() outlier_reason?: string;
  @IsOptional() @IsNumber() rating?: number;
  @IsOptional() @IsNumber() allowance?: number;
  /** 来源：manual（默认）/ ai_assisted（AI 切分接受）。逐条透传，统计采纳率 */
  @IsOptional() @IsString() source?: 'manual' | 'ai_assisted';
  @IsOptional() @IsString() @MaxLength(36) cycle_id?: string;
  @IsOptional() @IsString() @MaxLength(36) segment_id?: string;
  @IsOptional() @IsString() @MaxLength(64) video_id?: string | null;
  @IsOptional() @IsString() @MaxLength(36) cycle_action_key?: string;
  @IsOptional() @IsString() @MaxLength(36) template_element_id?: string;
  @IsOptional() @IsIn(['cycle', 'periodic']) activity_kind?: 'cycle' | 'periodic';
  @IsOptional() @IsNumber() @Min(0.01) frequency_qty?: number;
  @IsOptional() @IsIn(['piece', 'cycle']) frequency_unit?: 'piece' | 'cycle';
  @IsOptional() @IsBoolean() machine_enabled?: boolean;
  @IsOptional() @IsString() @MaxLength(120) machine_desc?: string | null;
  @IsOptional() @IsInt() @Min(0) machine_start_ms?: number | null;
  @IsOptional() @IsInt() @Min(0) machine_end_ms?: number | null;
  @IsOptional() @IsIn(['must_attend', 'free_to_leave']) wait_mode?: 'must_attend' | 'free_to_leave' | null;
}

export class CycleObservationDto {
  @IsString() @MaxLength(36) cycle_id!: string;
  @IsNumber() cycle_no!: number;
  @IsOptional() @IsInt() @Min(0) good_qty?: number;
  @IsNumber() start_ms!: number;
  @IsNumber() end_ms!: number;
  @IsIn(['normal', 'abnormal', 'incomplete', 'variant']) status!: string;
  @IsBoolean() include_in_stats!: boolean;
  @IsOptional() @IsString() @MaxLength(256) reason?: string;
  @IsOptional() @IsString() @MaxLength(36) cycle_template_id?: string;
  @IsOptional() @IsString() @MaxLength(36) segment_id?: string;
  @IsOptional() @IsString() @MaxLength(128) template_name?: string;
  @IsOptional() @IsIn(['normal', 'variant']) template_kind?: string;
}

export class WorkSegmentDto {
  @IsOptional() @IsString() @MaxLength(36) segment_id?: string;
  @IsInt() @Min(1) segment_no!: number;
  @IsString() @MaxLength(128) segment_name!: string;
  @IsIn(['per_piece', 'per_batch']) segment_kind!: 'per_piece' | 'per_batch';
  @IsOptional() @IsString() @MaxLength(64) video_id?: string | null;
  @IsOptional() @IsBoolean() is_required?: boolean;
  @IsOptional() @IsBoolean() include_in_ct?: boolean;
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CycleObservationDto)
  cycles!: CycleObservationDto[];
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ElementItemDto)
  elements!: ElementItemDto[];
}

/** Phase 3 / D1：可选任务上下文。不传 → 服务端 resolveTaskId 自动继承 / legacy 回落 */
export class TaskScopedDto {
  @IsOptional() @IsString() @MaxLength(32) task_id?: string;
}

export class SubmitElementsDto extends TaskScopedDto {
  /** 任务内必须为锁定基线或下一修订；已提交修订只读，缺省使用任务锁定版本。 */
  @IsOptional() @IsNumber() bol_version?: number;
  /** 有效循环数（V3 规则的服务端裁决字段；少于 3 个时不能提交） */
  @IsOptional() @IsNumber() cycle_count?: number;
  @IsOptional() @IsNumber() cv?: number;
  /** Explicit null means no persistent source asset; omission keeps the legacy manual sentinel. */
  @IsOptional() @IsString() video_id?: string | null;
  @IsOptional() @IsString() @MaxLength(256) sample_override_reason?: string;
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CycleObservationDto)
  cycles?: CycleObservationDto[];
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ElementItemDto)
  elements?: ElementItemDto[];
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => WorkSegmentDto)
  segments?: WorkSegmentDto[];
}

export class ImportCsvDto extends TaskScopedDto {
  @IsString() csv!: string;
}

export class UpdateVaClassDto extends TaskScopedDto {
  @IsString() va_class!: string;
  @IsString() reason!: string;
}

export class ConfirmVaClassDto extends TaskScopedDto {
  @IsOptional() @IsString() va_class?: string;
}
