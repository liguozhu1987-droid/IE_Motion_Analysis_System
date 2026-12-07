import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export const FEEDBACK_CATEGORIES = ['bug', 'feature', 'question', 'other'] as const;
export const FEEDBACK_AREAS = [
  'workbench', 'tasks', 'analysis', 'exports', 'ai', 'master_data', 'accounts', 'other',
] as const;
export const FEEDBACK_IMPACTS = ['low', 'medium', 'high', 'critical'] as const;
export const FEEDBACK_FREQUENCIES = ['once', 'intermittent', 'always', 'unknown'] as const;
export const FEEDBACK_STATUSES = [
  'new', 'triaging', 'needs_info', 'planned', 'in_progress', 'resolved', 'closed', 'duplicate', 'rejected',
] as const;
export const FEEDBACK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export const FEEDBACK_ROUTE_KEYS = [
  'dashboard', 'stations', 'improvements', 'settings', 'standard', 'master', 'ai-config', 'ai-usage',
  'videos', 'tasks', 'my-workbench', 'workbench', 'analysis', 'line-analysis', 'compare', 'diff', 'feedback',
  'admin-users', 'ai-suggestions', 'ai-segment', 'ai-waste', 'cases', 'help', 'unknown',
] as const;

export class CreateSystemFeedbackDto {
  @IsIn(FEEDBACK_CATEGORIES) category: typeof FEEDBACK_CATEGORIES[number];
  @IsIn(FEEDBACK_AREAS) area: typeof FEEDBACK_AREAS[number];
  @IsIn(FEEDBACK_IMPACTS) impact: typeof FEEDBACK_IMPACTS[number];
  @IsIn(FEEDBACK_FREQUENCIES) frequency: typeof FEEDBACK_FREQUENCIES[number];
  @IsIn(FEEDBACK_ROUTE_KEYS) route_key: typeof FEEDBACK_ROUTE_KEYS[number];
  @IsString() @MinLength(3) @MaxLength(160) title: string;
  @IsString() @MinLength(5) @MaxLength(4000) description: string;
  @IsOptional() @IsString() @MaxLength(4000) reproduction_steps?: string;
  @IsOptional() @IsString() @MaxLength(2000) expected_behavior?: string;
  @IsOptional() @IsString() @MaxLength(2000) actual_behavior?: string;
}

export class UpdateSystemFeedbackDto {
  @IsOptional() @IsIn(FEEDBACK_STATUSES) status?: typeof FEEDBACK_STATUSES[number];
  @IsOptional() @IsIn(FEEDBACK_PRIORITIES) priority?: typeof FEEDBACK_PRIORITIES[number];
  @IsOptional() @IsString() @MaxLength(64) assigned_to?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) triage_notes?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) root_cause?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) resolution?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) verification?: string | null;
  @IsOptional() @IsString() @MaxLength(64) fix_version?: string | null;
}
