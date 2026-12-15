import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, ValidateNested, Min, Max,
} from 'class-validator';
import {
  CASE_PRODUCERS, CASE_REJECT_REASON_CODES, ECRS_METHODS, ELEMENT_SOURCES, MOTION_ECONOMY_CODES,
} from '../../core/improvement/constants';

/** 5W1H：创建时可选（producer 可先落草稿）；审核采纳时必填（what/why/how ≥8 字） */
export class FiveW1HDto {
  @IsOptional() @IsString() @Length(0, 200) what?: string;
  @IsOptional() @IsString() @Length(0, 200) why?: string;
  @IsOptional() @IsString() @Length(0, 120) where?: string;
  @IsOptional() @IsString() @Length(0, 120) when?: string;
  @IsOptional() @IsString() @Length(0, 120) who?: string;
  @IsOptional() @IsString() @Length(0, 200) how?: string;
  @IsOptional() @IsString() @Length(0, 120) how_much?: string;
}

export class CreateCaseDto {
  /** 来源线：mixed 禁止进入 Case */
  @IsIn(ELEMENT_SOURCES as unknown as string[]) element_source!: string;
  @IsIn(CASE_PRODUCERS as unknown as string[]) producer!: string;
  @IsOptional() @IsString() @Length(0, 64) source_ref?: string;
  @IsOptional() @IsString() @Length(0, 32) task_id?: string;

  /** 引用当前版本、当前来源线内的要素 seq（服务端据此反查 element_id / VA / ST） */
  @IsArray() @ArrayMaxSize(200) @IsInt({ each: true }) element_seqs!: number[];

  @IsString() @Length(1, 32) waste_type!: string;
  @IsOptional() @IsString() @Length(0, 360) waste_evidence?: string;
  @IsOptional() @IsString() @Length(0, 128) trigger_ids?: string;

  @IsOptional() @ValidateNested() @Type(() => FiveW1HDto) five_w?: FiveW1HDto;

  @IsIn(ECRS_METHODS as unknown as string[]) ecrs!: string;
  /** 动作经济原则编码（ME1–ME10）；可空表示“无适用原则” */
  @IsOptional() @IsArray() @IsIn(MOTION_ECONOMY_CODES as unknown as string[], { each: true }) motion_economy?: string[];

  @IsString() @Length(10, 256) measure!: string;
  /** 折算系数（E 类忽略；缺省 0.5） */
  @IsOptional() @IsNumber() @Min(0.1) @Max(1) factor?: number;
  @IsOptional() @IsInt() @Min(1) @Max(3) difficulty?: number;
  @IsOptional() @IsString() @Length(0, 128) risk_flags?: string;
}

export class ReviewCaseDto {
  @IsIn(['accepted', 'rejected', 'ignored']) decision!: 'accepted' | 'rejected' | 'ignored';
  @IsOptional() @IsIn(CASE_REJECT_REASON_CODES as unknown as string[]) reject_code?: string;
  @IsOptional() @IsString() @Length(0, 256) reject_reason?: string;
  @IsOptional() @IsString() @Length(0, 256) decision_reason?: string;
}

/** 把已有 producer 明细提升为 Case：AI 建议 / 浪费识别 */
export class PromoteCasesDto {
  @IsIn(['ai_suggest', 'ai_waste']) producer!: 'ai_suggest' | 'ai_waste';
  @IsIn(ELEMENT_SOURCES as unknown as string[]) element_source!: string;
  @IsOptional() @IsString() @Length(0, 32) task_id?: string;
}

/** pending Case 的人工补全（5W1H / ECRS / 动作经济 / 措施）；审核后不可改 */
export class UpdateCaseDto {
  @IsOptional() @ValidateNested() @Type(() => FiveW1HDto) five_w?: FiveW1HDto;
  @IsOptional() @IsIn(ECRS_METHODS as unknown as string[]) ecrs?: string;
  @IsOptional() @IsArray() @IsIn(MOTION_ECONOMY_CODES as unknown as string[], { each: true }) motion_economy?: string[];
  @IsOptional() @IsString() @Length(10, 256) measure?: string;
  @IsOptional() @IsInt() @Min(1) @Max(3) difficulty?: number;
  @IsOptional() @IsString() @Length(0, 128) risk_flags?: string;
  @IsOptional() @IsString() @Length(1, 32) waste_type?: string;
}

export class UpdateActualsDto {
  @IsOptional() @IsString() @Length(0, 32) owner?: string;
  @IsOptional() @IsString() due?: string;
  @IsOptional() @IsString() @Length(0, 256) actual_measure?: string;
  @IsOptional() @IsString() actual_completed_at?: string;
  @IsOptional() @IsNumber() @Min(0) actual_save_s?: number;
}

export class VerifyCaseDto {
  /** 保留以便人工确认接口对手工提交 CT 返回明确错误。 */
  @IsOptional() @IsNumber() @Min(0) after_ct?: number;
  @IsOptional() @IsString() @Length(0, 256) note?: string;
}

export class CaseElementMappingGroupDto {
  @IsArray() @ArrayMaxSize(200) @ArrayUnique() @IsString({ each: true }) @Length(1, 96, { each: true })
  before_element_ids!: string[];

  @IsArray() @ArrayMaxSize(200) @ArrayUnique() @IsString({ each: true }) @Length(1, 96, { each: true })
  after_element_ids!: string[];

  @IsIn(['unchanged', 'modified', 'merged', 'split', 'removed', 'added', 'unmatched'])
  change_type!: string;

  @IsOptional() @IsString() @Length(0, 256) reason?: string;
}

export class SaveCaseAttributionDto {
  @IsInt() @Min(1) after_bol_version!: number;
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true })
  @Type(() => CaseElementMappingGroupDto)
  mappings!: CaseElementMappingGroupDto[];
}