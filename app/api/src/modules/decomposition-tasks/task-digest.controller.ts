import { Body, Controller, Get, Patch } from '@nestjs/common';
import { IsBoolean } from 'class-validator';
import { AuthUser } from '../../auth/auth-user.interface';
import { CurrentUser } from '../../rbac/current-user.decorator';
import { RequirePermission } from '../../rbac/require-permission.decorator';
import { TaskDigestService } from './task-digest.service';

class TaskDigestPreferenceDto {
  @IsBoolean()
  enabled!: boolean;
}

@Controller('me/workbench')
export class TaskDigestController {
  constructor(private readonly digests: TaskDigestService) {}

  @Get('digest')
  @RequirePermission('auth:self')
  getPreference(@CurrentUser() user: AuthUser) {
    return this.digests.getPreference(user);
  }

  @Patch('digest')
  @RequirePermission('auth:self')
  setPreference(@Body() body: TaskDigestPreferenceDto, @CurrentUser() user: AuthUser) {
    return this.digests.setPreference(body.enabled, user);
  }
}
