import { Module } from '@nestjs/common';
import { SystemFeedbackController } from './system-feedback.controller';
import { SystemFeedbackService } from './system-feedback.service';

@Module({
  controllers: [SystemFeedbackController],
  providers: [SystemFeedbackService],
})
export class SystemFeedbackModule {}
