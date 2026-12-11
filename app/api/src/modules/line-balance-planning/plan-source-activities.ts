import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Element } from '../../entities/element.entity';
import { LineBalancePlanItem } from '../../entities/line-balance-plan-item.entity';
import type { PlanTimeCategory, PlanWaitMode } from '../../entities/line-balance-plan-item.entity';
import type { BucketResolver } from '../batch-export/time-buckets';

export interface DerivedPlanActivity {
  timeCategory: PlanTimeCategory;
  description: string;
  standardTime: number;
  waitMode: PlanWaitMode | null;
}

function resolveWaitMode(element: Pick<Element, 'element_id' | 'wait_mode'>): PlanWaitMode {
  if (element.wait_mode == null) return 'free_to_leave';
  if (element.wait_mode === 'must_attend' || element.wait_mode === 'free_to_leave') return element.wait_mode;
  throw new BadRequestException(`来源动作 ${element.element_id} 的等待人员状态无效`);
}

/** 设备自主运行区间的实测时长（秒）；无有效区间时返回 null。设备时间不乘人员评比或宽放。 */
export function machineIntervalSeconds(
  element: Pick<Element, 'actor_kind' | 'dur_s' | 'machine_desc' | 'machine_start_ms' | 'machine_end_ms'>
    & { machine_interval_s?: number | null },
): number | null {
  if (element.actor_kind === 'machine') {
    const duration = Number(element.machine_interval_s ?? element.dur_s);
    return Number.isFinite(duration) && duration > 0 ? duration : null;
  }
  const start = Number(element.machine_start_ms);
  const end = Number(element.machine_end_ms);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return (end - start) / 1000;
}

export function derivePlanSourceActivities(
  element: Pick<Element, 'element_id' | 'actor_kind' | 'dur_s' | 'type' | 'desc' | 'wait_mode' | 'machine_desc' | 'machine_start_ms' | 'machine_end_ms'>
    & { machine_interval_s?: number | null },
  standardTime: number,
  resolveBucket: BucketResolver,
): DerivedPlanActivity[] {
  if (element.actor_kind === 'machine') {
    const machineTime = machineIntervalSeconds(element);
    return machineTime === null ? [] : [{
      timeCategory: 'machine',
      description: String(element.desc ?? '').trim() || '设备作业',
      standardTime: machineTime,
      waitMode: null,
    }];
  }
  const bucket = resolveBucket(element.type);
  const timeCategory = bucket === 'manual' ? 'work' : bucket;
  const activities: DerivedPlanActivity[] = [{
    timeCategory,
    description: element.desc,
    standardTime,
    waitMode: timeCategory === 'wait' ? resolveWaitMode(element) : null,
  }];
  const machineTime = element.machine_interval_s ?? machineIntervalSeconds(element);
  if (machineTime != null && machineTime > 0) {
    activities.push({
      timeCategory: 'machine',
      description: String(element.machine_desc ?? '').trim() || '设备运行',
      standardTime: machineTime,
      waitMode: null,
    });
  }
  return activities;
}

export function projectDraftPlanItems(
  items: LineBalancePlanItem[],
  elements: Element[],
  resolveBucket: BucketResolver,
): LineBalancePlanItem[] {
  const elementById = new Map(elements.map((element) => [element.element_id, element]));
  const projected = items.map((item) => {
    const element = item.source_element_id ? elementById.get(item.source_element_id) : undefined;
    if (!element) return item;
    if (item.time_category == null) {
      const [activity] = derivePlanSourceActivities(element, Number(item.standard_time_s), resolveBucket);
      return Object.assign(new LineBalancePlanItem(), item, {
        time_category: activity.timeCategory,
        description: activity.description,
        standard_time_s: activity.standardTime,
        wait_mode: item.wait_mode ?? activity.waitMode,
        source_derived: true,
      });
    }
    if (item.time_category === 'wait' && item.wait_mode == null) {
      return Object.assign(new LineBalancePlanItem(), item, {
        wait_mode: resolveWaitMode(element),
        source_derived: true,
      });
    }
    return item;
  });
  const machineItems: LineBalancePlanItem[] = [];
  const machineItemsAddedForSource = new Set<string>();

  for (const item of projected) {
    const sourceId = item.source_element_id;
    if (!sourceId || item.time_category === 'machine' || machineItemsAddedForSource.has(sourceId)) continue;
    const element = elementById.get(sourceId);
    if (!element) continue;
    const machineActivity = derivePlanSourceActivities(
      element,
      Number(item.standard_time_s),
      resolveBucket,
    ).slice(1).find((activity) => activity.timeCategory === 'machine');
    if (!machineActivity) continue;
    const alreadyProjected = projected.some((candidate) =>
      candidate.source_element_id === sourceId
      && candidate.time_category === 'machine'
      && Math.abs(Number(candidate.source_std_time_s) - machineActivity.standardTime) < 0.005);
    if (alreadyProjected) continue;

    const parallelGroup = item.parallel_group ?? randomUUID();
    if (!item.parallel_group) {
      Object.assign(item, { parallel_group: parallelGroup, source_derived: true });
    }
    machineItems.push(Object.assign(new LineBalancePlanItem(), item, {
      item_id: randomUUID(),
      description: machineActivity.description,
      source_std_time_s: machineActivity.standardTime,
      standard_time_s: machineActivity.standardTime,
      time_category: 'machine',
      parallel_group: parallelGroup,
      wait_mode: null,
      operator_required: 0,
      source_derived: true,
    }));
    machineItemsAddedForSource.add(sourceId);
  }

  return [...projected, ...machineItems];
}
