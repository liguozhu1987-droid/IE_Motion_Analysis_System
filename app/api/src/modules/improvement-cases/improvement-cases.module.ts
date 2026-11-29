import { forwardRef, Module } from '@nestjs/common';
import { ImprovementCasesService } from './improvement-cases.service';
import { ImprovementCasesController, StationCasesController } from './improvement-cases.controller';
import { AnalysisModule } from '../analysis/analysis.module';
import { StationsModule } from '../stations/stations.module';
import { SuggestionsModule } from '../suggestions/suggestions.module';
import { AiSuggestModule } from '../ai-suggest/ai-suggest.module';
import { AiWasteModule } from '../ai-waste/ai-waste.module';

/** 改善闭环 Case（阶段 1）：统一机会/决策/实施/实际节省。 */
@Module({
  imports: [AnalysisModule, StationsModule, SuggestionsModule, forwardRef(() => AiSuggestModule), AiWasteModule],
  controllers: [StationCasesController, ImprovementCasesController],
  providers: [ImprovementCasesService],
  exports: [ImprovementCasesService],
})
export class ImprovementCasesModule {}