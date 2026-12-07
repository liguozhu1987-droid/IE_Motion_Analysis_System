import { In, type DataSource } from 'typeorm';
import { CycleTemplateElement } from '../../entities/cycle-template-element.entity';
import type { CycleSample, CycleTemplateAction } from './cycle-metrics';

export async function loadCycleTemplateActions(
  dataSource: DataSource,
  cycles: CycleSample[],
): Promise<CycleTemplateAction[]> {
  const templateIds = [...new Set(cycles
    .map((cycle) => String(cycle.cycle_template_id ?? '').trim())
    .filter(Boolean))];
  if (templateIds.length === 0) return [];

  const elements = await dataSource.getRepository(CycleTemplateElement).find({
    where: { cycle_template_id: In(templateIds) },
    order: { cycle_template_id: 'ASC', step_no: 'ASC' },
  });
  return elements.map((element) => ({
    cycle_template_id: element.cycle_template_id,
    template_element_id: element.template_element_id,
    cycle_action_key: element.cycle_action_key,
    step_no: Number(element.step_no),
    offset_ms: Number(element.offset_ms),
    dur_s: Number(element.dur_s),
    hand: element.hand,
    type: element.type,
    desc: element.desc,
    va_class: element.va_class,
  }));
}
