import { stdTime } from './constants';

interface CycleLike {
  cycle_id: string;
  cycle_no: number;
  good_qty: number;
  status: string;
  include_in_stats: boolean;
  cycle_template_id?: string | null;
  start_ms: number;
  end_ms?: number;
}

type StationOperationMode = 'person_only' | 'human_machine' | 'machine_only';

interface ActionLike {
  key: string;
  cycle_id?: string;
  cycle_action_key?: string;
  template_element_id?: string;
  seq: number;
  start_ms: number;
  dur_s: number;
  actor_kind?: 'person' | 'machine';
  rating: number;
  allowance: number;
  hand: string;
  type: string;
  desc: string;
  va_class: string;
  source?: string;
  rated?: 'batch' | 'hand';
  outlier_flag: number;
  activity_kind?: 'cycle' | 'periodic';
  frequency_qty?: number;
  frequency_unit?: 'piece' | 'cycle';
}

interface TemplateLike {
  cycle_template_id: string;
  elements: Array<{
    template_element_id: string;
    cycle_action_key?: string | null;
    step_no: number;
    hand: string;
    type: string;
    desc: string;
    va_class: string;
  }>;
}

interface ActionEntry {
  cycle: CycleLike;
  action: ActionLike;
  key: string;
  signature: string;
  explicitKey: string | null;
  statisticalOutlier?: boolean;
}

const MIN_OUTLIER_SAMPLES = 5;

export interface WorkbenchCycleSamplePolicy {
  min_cycles: number;
  cv_threshold: number;
  high_cv_min_cycles: number;
}

export interface WorkbenchSampleAdequacy {
  status: 'invalid' | 'unknown' | 'insufficient' | 'met';
  sampleCount: number | null;
  requiredCount: number | null;
  remainingCount: number | null;
}

export function parseWorkbenchCycleSamplePolicy(content: Record<string, unknown>): WorkbenchCycleSamplePolicy | null {
  const { min_cycles, cv_threshold, high_cv_min_cycles } = content;
  if (typeof min_cycles !== 'number' || !Number.isInteger(min_cycles) || min_cycles < 1
    || typeof cv_threshold !== 'number' || !Number.isFinite(cv_threshold) || cv_threshold < 0
    || typeof high_cv_min_cycles !== 'number' || !Number.isInteger(high_cv_min_cycles) || high_cv_min_cycles < min_cycles) {
    return null;
  }
  return {
    min_cycles,
    cv_threshold,
    high_cv_min_cycles,
  };
}

export function assessWorkbenchSampleAdequacy(
  sampleCount: number | null,
  cv: number | null,
  policy: WorkbenchCycleSamplePolicy | null,
): WorkbenchSampleAdequacy {
  if (sampleCount === null || !Number.isInteger(sampleCount) || sampleCount < 0) {
    return { status: 'invalid', sampleCount, requiredCount: null, remainingCount: null };
  }
  if (!policy) return { status: 'unknown', sampleCount, requiredCount: null, remainingCount: null };

  const requiredCount = cv !== null && Number.isFinite(cv) && cv > policy.cv_threshold
    ? policy.high_cv_min_cycles
    : policy.min_cycles;
  return {
    status: sampleCount >= requiredCount ? 'met' : 'insufficient',
    sampleCount,
    requiredCount,
    remainingCount: Math.max(0, requiredCount - sampleCount),
  };
}

export function effectiveWorkbenchCycles<T extends Pick<CycleLike, 'include_in_stats' | 'good_qty'>>(
  cycles: readonly T[],
): T[] {
  return cycles.filter((cycle) => cycle.include_in_stats && cycle.good_qty > 0);
}

function median(sorted: number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function quantile(sorted: number[], probability: number): number {
  const position = (sorted.length - 1) * probability;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function isStatisticalOutlier(values: number[], candidate: number): boolean {
  const sorted = [...values].sort((a, b) => a - b);
  const center = median(sorted);
  const deviations = sorted.map((value) => Math.abs(value - center)).sort((a, b) => a - b);
  const mad = median(deviations);
  if (mad > 0) return Math.abs(0.6745 * (candidate - center) / mad) > 3.5;
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;
  return candidate < q1 - 1.5 * iqr || candidate > q3 + 1.5 * iqr;
}

function markStatisticalOutliers(entries: ActionEntry[]): number {
  const byKey = new Map<string, ActionEntry[]>();
  for (const entry of entries) {
    if (Number(entry.action.outlier_flag) === 1) continue;
    const samples = byKey.get(entry.key) ?? [];
    samples.push(entry);
    byKey.set(entry.key, samples);
  }
  let marked = 0;
  for (const samples of byKey.values()) {
    const values = samples
      .map((entry) => Number(entry.action.dur_s) / Number(entry.cycle.good_qty))
      .filter((value) => Number.isFinite(value) && value > 0);
    if (values.length < MIN_OUTLIER_SAMPLES) continue;
    for (const entry of samples) {
      const perPieceTime = Number(entry.action.dur_s) / Number(entry.cycle.good_qty);
      if (Number.isFinite(perPieceTime) && perPieceTime > 0 && isStatisticalOutlier(values, perPieceTime)) {
        entry.statisticalOutlier = true;
        marked += 1;
      }
    }
  }
  return marked;
}

function regularEntry(entry: ActionEntry | undefined): entry is ActionEntry {
  return Boolean(entry && Number(entry.action.outlier_flag) !== 1 && !entry.statisticalOutlier);
}

function round2(value: number): number {
  const scaled = value * 100;
  return Math.round(scaled + Number.EPSILON * Math.abs(scaled)) / 100;
}

function intervalUnionSeconds(intervals: Array<{ start: number; end: number }>): number {
  const ordered = intervals.filter((interval) => interval.end > interval.start)
    .sort((left, right) => left.start - right.start);
  let totalMs = 0;
  let rangeStart: number | null = null;
  let rangeEnd = 0;
  for (const interval of ordered) {
    if (rangeStart === null) {
      rangeStart = interval.start;
      rangeEnd = interval.end;
    } else if (interval.start <= rangeEnd) {
      rangeEnd = Math.max(rangeEnd, interval.end);
    } else {
      totalMs += rangeEnd - rangeStart;
      rangeStart = interval.start;
      rangeEnd = interval.end;
    }
  }
  if (rangeStart !== null) totalMs += rangeEnd - rangeStart;
  return totalMs / 1000;
}

function machineCategory(element: ActionLike): 'va' | 'rnva' | 'nva' {
  const explicitClassification = /\[VA(?:改判|确认)\|/.test(element.desc);
  if (element.va_class === 'NVA' && !explicitClassification) return 'rnva';
  if (element.va_class === 'VA') return 'va';
  if (element.va_class === 'NVA') return 'nva';
  return 'rnva';
}

function machineCategoryBreakdown(
  elements: ActionLike[],
  cycles: CycleLike[],
  ct: number,
): Pick<WorkbenchStandardBreakdown, 'va' | 'rnva' | 'nva'> {
  const weights = { va: 0, rnva: 0, nva: 0 };
  const included = cycles.filter((cycle) => cycle.include_in_stats && cycle.good_qty > 0);
  if (included.length > 0) {
    const standardCycles = included.filter((cycle) => cycle.status === 'normal' || cycle.status === 'variant');
    for (const cycle of standardCycles) {
      const byClass: Record<'va' | 'rnva' | 'nva', Array<{ start: number; end: number }>> = {
        va: [], rnva: [], nva: [],
      };
      for (const element of elements) {
        if (element.actor_kind !== 'machine' || element.cycle_id !== cycle.cycle_id
          || Number(element.outlier_flag) === 1) continue;
        const start = Math.max(Number(cycle.start_ms), Number(element.start_ms));
        const end = Math.min(Number(cycle.end_ms ?? Number.POSITIVE_INFINITY),
          Number(element.start_ms) + Math.round(Number(element.dur_s) * 1000));
        if (end > start) byClass[machineCategory(element)].push({ start, end });
      }
      for (const key of Object.keys(byClass) as Array<keyof typeof byClass>) {
        weights[key] += intervalUnionSeconds(byClass[key]) / Math.max(1, Number(cycle.good_qty));
      }
    }
  } else {
    const groups = new Map<string, ActionLike[]>();
    for (const element of elements) {
      if (element.actor_kind !== 'machine' || Number(element.outlier_flag) === 1) continue;
      const group = element.cycle_id ?? 'unassigned';
      groups.set(group, [...(groups.get(group) ?? []), element]);
    }
    for (const group of groups.values()) {
      const byClass: Record<'va' | 'rnva' | 'nva', Array<{ start: number; end: number }>> = {
        va: [], rnva: [], nva: [],
      };
      for (const element of group) {
        const start = Number(element.start_ms);
        const end = start + Math.round(Number(element.dur_s) * 1000);
        if (end > start) byClass[machineCategory(element)].push({ start, end });
      }
      for (const key of Object.keys(byClass) as Array<keyof typeof byClass>) {
        weights[key] += intervalUnionSeconds(byClass[key]) / Math.max(1, groups.size);
      }
    }
  }

  const weightTotal = weights.va + weights.rnva + weights.nva;
  if (ct <= 0) return { va: 0, rnva: 0, nva: 0 };
  if (weightTotal <= 0) return { va: 0, rnva: ct, nva: 0 };
  const result = {
    va: round2(ct * weights.va / weightTotal),
    rnva: round2(ct * weights.rnva / weightTotal),
    nva: round2(ct * weights.nva / weightTotal),
  };
  const primary = (Object.keys(weights) as Array<keyof typeof weights>)
    .sort((left, right) => weights[right] - weights[left])[0];
  result[primary] = round2(result[primary] + ct - result.va - result.rnva - result.nva);
  return result;
}

export interface WorkbenchStandardBreakdown {
  ct: number;
  va: number;
  rnva: number;
  nva: number;
  outliers: number;
}

export interface WorkbenchSegmentBreakdownInput {
  include_in_ct: boolean | number;
  operation_mode?: StationOperationMode;
  cycles: CycleLike[];
  elements: ActionLike[];
  templates: TemplateLike[];
}

export interface WorkbenchStationBreakdown extends WorkbenchStandardBreakdown {
  elementCount: number;
  unratedCount: number;
  vaPct: number;
  handCount: Record<'L' | 'R' | 'B', number>;
}

function normalizedDescription(description: string): string {
  return String(description ?? '')
    .replace(/\[VA(改判|确认)\|[^\]]*\]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function descriptorBase(action: Pick<ActionLike, 'type' | 'hand' | 'source' | 'desc'>, withSource: boolean): string {
  const parts = [String(action.type ?? '').trim().toLowerCase(), String(action.hand ?? '').trim().toLowerCase()];
  if (withSource) parts.push(String(action.source ?? '').trim().toLowerCase());
  parts.push(normalizedDescription(action.desc));
  return JSON.stringify(parts);
}

function periodicPerPiece(element: ActionLike, cycles: CycleLike[]): number {
  const frequency = Number(element.frequency_qty ?? 1);
  if (!Number.isFinite(frequency) || frequency <= 0) return 0;
  let divisor = frequency;
  if (element.frequency_unit === 'cycle') {
    const samples = cycles.filter((cycle) => cycle.include_in_stats
      && cycle.good_qty > 0
      && (cycle.status === 'normal' || cycle.status === 'variant'));
    if (samples.length === 0) return 0;
    const averageQty = samples.reduce((sum, cycle) => sum + cycle.good_qty, 0) / samples.length;
    divisor *= averageQty;
  }
  return round2(stdTime(element.dur_s, element.rating, element.allowance) / divisor);
}

export function calculateWorkbenchStandardBreakdown(
  cycles: CycleLike[],
  elements: ActionLike[],
  templates: TemplateLike[],
  operationMode: StationOperationMode = 'person_only',
): WorkbenchStandardBreakdown {
  let ct = 0;
  let va = 0;
  let rnva = 0;
  let nva = 0;
  let outliers = 0;
  if (cycles.length === 0) {
    for (const element of elements.filter((item) => item.actor_kind !== 'machine')) {
      if (Number(element.outlier_flag) === 1) {
        outliers += 1;
        continue;
      }
      const standardTime = element.activity_kind === 'periodic'
        ? periodicPerPiece(element, cycles)
        : stdTime(element.dur_s, element.rating, element.allowance);
      ct += standardTime;
      if (element.va_class === 'VA') va += standardTime;
      else if (element.va_class === 'RNVA') rnva += standardTime;
      else nva += standardTime;
    }
    const machineGroups = new Map<string, ActionLike[]>();
    for (const element of elements.filter((item) => item.actor_kind === 'machine' && Number(item.outlier_flag) !== 1)) {
      const group = element.cycle_id ?? 'unassigned';
      machineGroups.set(group, [...(machineGroups.get(group) ?? []), element]);
    }
    const machineTimes = [...machineGroups.values()].map((group) => intervalUnionSeconds(group.map((element) => ({
      start: Number(element.start_ms),
      end: Number(element.start_ms) + Math.round(Number(element.dur_s) * 1000),
    }))));
    const machineAverage = machineTimes.length > 0
      ? machineTimes.reduce((sum, duration) => sum + duration, 0) / machineTimes.length
      : 0;
    const machineCt = round2(operationMode === 'machine_only' ? machineAverage : ct);
    const machineBreakdown = operationMode === 'machine_only'
      ? machineCategoryBreakdown(elements, cycles, machineCt)
      : { va, rnva, nva };
    return {
      ct: machineCt,
      va: machineBreakdown.va,
      rnva: machineBreakdown.rnva,
      nva: machineBreakdown.nva,
      outliers,
    };
  }

  const included = cycles.filter((cycle) => cycle.include_in_stats && cycle.good_qty > 0);
  const standardCycles = included.filter((cycle) => cycle.status === 'normal' || cycle.status === 'variant');
  const normalCycles = standardCycles.filter((cycle) => cycle.status === 'normal');
  for (const element of elements.filter((item) => item.activity_kind === 'periodic' && item.actor_kind !== 'machine')) {
    if (Number(element.outlier_flag) === 1) {
      outliers += 1;
      continue;
    }
    const standardTime = periodicPerPiece(element, standardCycles);
    ct += standardTime;
    if (element.va_class === 'VA') va += standardTime;
    else if (element.va_class === 'RNVA') rnva += standardTime;
    else nva += standardTime;
  }
  const representative = [...normalCycles].sort((a, b) => a.cycle_no - b.cycle_no)[0];
  if (!representative) return { ct, va, rnva, nva, outliers };
  outliers += elements.filter((element) =>
    element.activity_kind !== 'periodic'
      && element.cycle_id === representative.cycle_id
      && Number(element.outlier_flag) === 1).length;

  const template = templates.find((item) => item.cycle_template_id === representative.cycle_template_id);
  const templateElements = [...(template?.elements ?? [])].sort((a, b) => a.step_no - b.step_no);
  const templateKeyById = new Map(templateElements.map((item) => [item.template_element_id, `template:${item.template_element_id}`]));
  const templateKeyByAction = new Map(templateElements
    .filter((item) => String(item.cycle_action_key ?? '').trim())
    .map((item) => [String(item.cycle_action_key).trim(), `template:${item.template_element_id}`]));
  const templateKeyByDescriptor = new Map<string, string>();
  const templateOccurrences = new Map<string, number>();
  for (const item of templateElements) {
    const base = descriptorBase(item, false);
    const occurrence = (templateOccurrences.get(base) ?? 0) + 1;
    templateOccurrences.set(base, occurrence);
    templateKeyByDescriptor.set(`${base}#${occurrence}`, `template:${item.template_element_id}`);
  }

  const entries: ActionEntry[] = [];
  for (const cycle of standardCycles) {
    const occurrences = new Map<string, number>();
    const descriptorOccurrences = new Map<string, number>();
    const explicitOccurrences = new Map<string, number>();
    const ordered = elements
      .filter((element) => element.cycle_id === cycle.cycle_id && element.actor_kind !== 'machine')
      .sort((a, b) => a.start_ms - b.start_ms || a.seq - b.seq);
    for (const action of ordered) {
      const sourceBase = descriptorBase(action, true);
      const sourceOccurrence = (occurrences.get(sourceBase) ?? 0) + 1;
      occurrences.set(sourceBase, sourceOccurrence);
      const signature = `${sourceBase}#${sourceOccurrence}`;
      const descriptor = descriptorBase(action, false);
      const descriptorOccurrence = (descriptorOccurrences.get(descriptor) ?? 0) + 1;
      descriptorOccurrences.set(descriptor, descriptorOccurrence);
      const actionKey = String(action.cycle_action_key ?? '').trim();
      const explicitBase = actionKey ? `${String(action.source ?? '').trim()}:${actionKey}` : '';
      const explicitOccurrence = explicitBase ? (explicitOccurrences.get(explicitBase) ?? 0) + 1 : 0;
      if (explicitBase) explicitOccurrences.set(explicitBase, explicitOccurrence);
      const explicitKey = explicitBase ? `${explicitBase}#${explicitOccurrence}` : null;
      const templateKey = (action.template_element_id
        ? templateKeyById.get(action.template_element_id)
        : undefined)
        ?? (actionKey ? templateKeyByAction.get(actionKey) : undefined)
        ?? templateKeyByDescriptor.get(`${descriptor}#${descriptorOccurrence}`);
      entries.push({ cycle, action, signature, explicitKey, key: templateKey ?? '' });
    }
  }

  const explicitBySignature = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (!entry.explicitKey) continue;
    const matches = explicitBySignature.get(entry.signature) ?? new Set<string>();
    matches.add(entry.explicitKey);
    explicitBySignature.set(entry.signature, matches);
  }
  for (const entry of entries) {
    if (entry.key) continue;
    const matches = explicitBySignature.get(entry.signature);
    // 仅当同一 signature（类型+手别+来源+描述+循环内次序）跨循环唯一映射到同一个
    // explicitKey 时，才把它当作可靠的共享槽位键（复制循环场景）；否则回落到描述级
    // legacy 键，让独立分解的循环也能按描述对齐，避免随机 cycle_action_key 短路描述匹配。
    entry.key = matches?.size === 1
      ? `slot:${[...matches][0]}`
      : `legacy:${entry.signature}`;
  }

  outliers += markStatisticalOutliers(entries);
  const byCycle = new Map<string, Map<string, ActionEntry>>();
  for (const entry of entries) {
    const actions = byCycle.get(entry.cycle.cycle_id) ?? new Map<string, ActionEntry>();
    if (!actions.has(entry.key)) actions.set(entry.key, entry);
    byCycle.set(entry.cycle.cycle_id, actions);
  }
  const baselineKeys = new Set<string>();
  const templateMode = templateElements.length > 0;
  if (templateMode) {
    for (const item of templateElements) baselineKeys.add(`template:${item.template_element_id}`);
  } else if (normalCycles.length > 0) {
    for (const key of new Set(entries.map((entry) => entry.key))) {
      const coverage = normalCycles.filter((cycle) => {
        const entry = byCycle.get(cycle.cycle_id)?.get(key);
        return regularEntry(entry);
      }).length;
      if (coverage / normalCycles.length >= 2 / 3) baselineKeys.add(key);
    }
  }

  const templateByKey = new Map(templateElements.map((item) => [`template:${item.template_element_id}`, item]));
  for (const key of baselineKeys) {
    const samples = standardCycles
      .map((cycle) => byCycle.get(cycle.cycle_id)?.get(key))
      .filter(regularEntry);
    if (samples.length === 0) continue;
    const sampleQty = samples.reduce((sum, entry) => sum + entry.cycle.good_qty, 0);
    if (sampleQty <= 0) continue;
    const standardTime = samples.reduce((sum, entry) =>
      sum + stdTime(entry.action.dur_s, entry.action.rating, entry.action.allowance), 0) / sampleQty;
    const vaClass = templateByKey.get(key)?.va_class
      ?? byCycle.get(representative.cycle_id)?.get(key)?.action.va_class
      ?? samples[0].action.va_class;
    ct += standardTime;
    if (vaClass === 'VA') va += standardTime;
    else if (vaClass === 'RNVA') rnva += standardTime;
    else nva += standardTime;
  }

  const machineTotal = standardCycles.reduce((total, cycle) => {
    const cycleStart = Number(cycle.start_ms);
    const cycleEnd = Number.isFinite(Number(cycle.end_ms)) ? Number(cycle.end_ms) : Number.POSITIVE_INFINITY;
    const machineDuration = intervalUnionSeconds(elements
      .filter((element) => element.actor_kind === 'machine'
        && element.cycle_id === cycle.cycle_id
        && Number(element.outlier_flag) !== 1)
      .map((element) => ({
        start: Math.max(cycleStart, Number(element.start_ms)),
        end: Math.min(cycleEnd, Number(element.start_ms) + Math.round(Number(element.dur_s) * 1000)),
      })));
    return {
      duration: total.duration + machineDuration,
      goodQty: total.goodQty + (machineDuration > 0 ? Math.max(1, Number(cycle.good_qty)) : 0),
    };
  }, { duration: 0, goodQty: 0 });
  if (operationMode === 'machine_only') {
    ct = machineTotal.goodQty > 0 ? machineTotal.duration / machineTotal.goodQty : 0;
    const breakdown = machineCategoryBreakdown(elements, cycles, ct);
    va = breakdown.va;
    rnva = breakdown.rnva;
    nva = breakdown.nva;
  }

  return { ct: round2(ct), va: round2(va), rnva: round2(rnva), nva: round2(nva), outliers };
}

export function calculateWorkbenchStationBreakdown(
  segments: WorkbenchSegmentBreakdownInput[],
): WorkbenchStationBreakdown {
  let ct = 0;
  let va = 0;
  let rnva = 0;
  let nva = 0;
  let outliers = 0;
  let elementCount = 0;
  let unratedCount = 0;
  const handCount: Record<'L' | 'R' | 'B', number> = { L: 0, R: 0, B: 0 };

  for (const segment of segments) {
    elementCount += segment.elements.length;
    for (const element of segment.elements) {
      if (element.actor_kind !== 'machine'
        && element.activity_kind !== 'periodic'
        && (element.hand === 'L' || element.hand === 'R' || element.hand === 'B')) {
        handCount[element.hand] += 1;
      }
    }

    const breakdown = calculateWorkbenchStandardBreakdown(
      segment.cycles,
      segment.elements,
      segment.templates,
      segment.operation_mode,
    );
    outliers += breakdown.outliers;
    if (segment.include_in_ct !== true && Number(segment.include_in_ct) !== 1) continue;

    ct += breakdown.ct;
    va += breakdown.va;
    rnva += breakdown.rnva;
    nva += breakdown.nva;
    unratedCount += segment.elements.filter((element) =>
      element.actor_kind !== 'machine' && !element.rated).length;
  }

  const roundedCt = round2(ct);
  const roundedVa = round2(va);
  return {
    ct: roundedCt,
    va: roundedVa,
    rnva: round2(rnva),
    nva: round2(nva),
    outliers,
    elementCount,
    unratedCount,
    vaPct: roundedCt > 0 ? Math.round((roundedVa / roundedCt) * 1000) / 10 : 0,
    handCount,
  };
}
