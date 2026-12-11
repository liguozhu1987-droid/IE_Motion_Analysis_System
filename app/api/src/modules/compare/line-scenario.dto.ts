import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsString, Max, MaxLength, Min,
  ValidateNested,
} from 'class-validator';

export class LineScenarioStationSelectionDto {
  @IsString()
  @MaxLength(32)
  station_id: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  after_version: number;
}

export class LineScenarioRequestDto {
  @IsIn(['manual', 'ai_assisted'])
  source: 'manual' | 'ai_assisted';

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => LineScenarioStationSelectionDto)
  selections: LineScenarioStationSelectionDto[];
}
