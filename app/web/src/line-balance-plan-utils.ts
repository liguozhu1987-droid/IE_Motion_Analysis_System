import type { LineBalancePlanAnalysis, LineBalancePlanItem } from './api';

type SourcePairMetadata = Partial<Pick<
  LineBalancePlanItem,
  | 'item_id'
  | 'source_element_id'
  | 'source_segment_id'
  | 'station_id'
  | 'station_order'
  | 'parallel_group'
  | 'time_category'
>> & { client_key: string };

type AssignableItem = Pick<LineBalancePlanItem, 'op_code' | 'op_order'>
  & Pick<LineBalancePlanItem, 'station_operation_mode'>
  & SourcePairMetadata;

export function isOperatorAssignablePlanItem(
  item: Pick<LineBalancePlanItem, 'station_operation_mode'>,
): boolean {
  return item.station_operation_mode !== 'machine_only';
}

export interface PlanAssignmentDisplayRow<T extends LineBalancePlanItem & { client_key: string }> {
  item: T;
  index: number;
  machineItem?: T;
  machineIndex?: number;
}

function sourcePairKey(item: SourcePairMetadata): string | null {
  if (
    !item.source_element_id
    || !item.station_id
    || !item.parallel_group
    || item.station_order == null
    || !['work', 'walk', 'wait', 'machine'].includes(item.time_category ?? '')
  ) return null;
  return JSON.stringify([
    item.source_element_id,
    item.source_segment_id ?? null,
    item.station_id,
    item.station_order,
    item.parallel_group,
  ]);
}

function parallelMachinePairs<T extends SourcePairMetadata>(
  items: readonly T[],
  timeline?: ReadonlyMap<string, Pick<LineBalancePlanAnalysis['timeline'][number], 'start_s' | 'end_s'>>,
): Map<string, [T, T]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = sourcePairKey(item);
    if (key) groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  const pairs = new Map<string, [T, T]>();
  for (const [key, rows] of groups) {
    const machineRows = rows.filter((item) => item.time_category === 'machine');
    const personRows = rows.filter((item) => (
      item.time_category === 'work' || item.time_category === 'walk' || item.time_category === 'wait'
    ));
    if (machineRows.length !== 1 || personRows.length === 0) continue;
    const person = timeline
      ? personRows.filter((item) => sameParallelStart(item, machineRows[0], timeline))
      : rows.length === 2 && personRows.length === 1 ? personRows : [];
    if (person.length !== 1) continue;
    pairs.set(machineRows[0].client_key, [person[0], machineRows[0]]);
    pairs.set(person[0].client_key, [person[0], machineRows[0]]);
  }
  return pairs;
}

function sameParallelStart(
  person: SourcePairMetadata,
  machine: SourcePairMetadata,
  timeline: ReadonlyMap<string, Pick<LineBalancePlanAnalysis['timeline'][number], 'start_s' | 'end_s'>>,
): boolean {
  const personTime = timeline.get(person.item_id ?? person.client_key);
  const machineTime = timeline.get(machine.item_id ?? machine.client_key);
  if (!personTime || !machineTime) return false;
  return Math.abs(personTime.start_s - machineTime.start_s) <= 0.01
    && Math.min(personTime.end_s, machineTime.end_s) + 0.01
      >= Math.max(personTime.start_s, machineTime.start_s);
}

const ISSUE_LABELS: Record<string, string> = {
  'invalid-time': '标准时间必须大于 0 秒',
  unclassified: '时间类别尚未选择',
  'wait-mode-required': '等待方式尚未选择',
  'walk-route-required': '走动起点或终点尚未选择',
  'unknown-station': '计划工位不在当前任务中',
  'unknown-operator': '计划 OP 不存在',
  'machine-only-requires-machine-time': '纯设备工位只能包含 Machine 作业',
  'machine-only-operator-assignment': '纯设备作业不能分配 OP 或要求人员看守',
  'station-order-collision': '工位顺序重复且未正确设置并行组',
  'operator-order-collision': 'OP 顺序重复且未正确设置并行组',
  'operator-parallel-conflict': '同一 OP 的人员作业发生并行冲突',
  'machine-parallel-conflict': '同一工位的设备作业发生并行冲突',
  'dependency-cycle': '工位与 OP 顺序形成循环依赖',
  'no-operators': '方案至少需要一个 OP',
  'no-items': '方案尚无计划作业',
  'missing-takt': '客户 takt 尚未确认',
};

export interface PlanIssueGroup {
  code: string;
  label: string;
  count: number;
  itemIds: string[];
}

export function planWctTimeCells(
  item: Pick<LineBalancePlanItem, 'time_category' | 'standard_time_s'>,
  machineItem?: Pick<LineBalancePlanItem, 'time_category' | 'standard_time_s'>,
): Record<'work' | 'machine' | 'walk' | 'wait' | 'ct', number | null> {
  const rawTime = Number(item.standard_time_s);
  const time = Number.isFinite(rawTime) ? rawTime : null;
  const rawMachineTime = Number(machineItem?.standard_time_s ?? item.standard_time_s);
  const machineTime = Number.isFinite(rawMachineTime) ? rawMachineTime : null;
  return {
    work: item.time_category === 'work' ? time : null,
    machine: machineItem?.time_category === 'machine'
      ? machineTime
      : item.time_category === 'machine' ? time : null,
    walk: item.time_category === 'walk' ? time : null,
    wait: item.time_category === 'wait' ? time : null,
    ct: time,
  };
}

export function formatPlanTime(value: number | string): string {
  const time = Number(value);
  return Number.isFinite(time) ? time.toFixed(1) : '—';
}

export function normalizePlanCode(code: string | null | undefined): string {
  return code?.trim().toUpperCase() ?? '';
}

export function planCodeRowBackgrounds(
  codes: readonly (string | null | undefined)[],
): Map<string, string> {
  const uniqueCodes = [...new Set(codes.map(normalizePlanCode).filter(Boolean))];
  return new Map(uniqueCodes.map((code, index) => [
    code,
    index % 2 === 0
      ? 'var(--card-solid)'
      : 'color-mix(in srgb, var(--blue) 10%, var(--card-solid))',
  ]));
}

export function filterPlanAssignmentRows<T extends LineBalancePlanItem & { client_key: string }>(
  rows: readonly PlanAssignmentDisplayRow<T>[],
  selectedCodes: ReadonlySet<string>,
  selectedStationIds: ReadonlySet<string>,
  stationCodeById: ReadonlyMap<string, string>,
): PlanAssignmentDisplayRow<T>[] {
  return rows.filter(({ item }) => {
    const code = normalizePlanCode(stationCodeById.get(item.station_id) ?? item.station_code_snapshot ?? '');
    return (!selectedCodes.size || selectedCodes.has(code))
      && (!selectedStationIds.size || selectedStationIds.has(item.station_id));
  });
}

export function groupParallelMachineItems<T extends LineBalancePlanItem & { client_key: string }>(
  rows: readonly { item: T; index: number }[],
  timeline?: ReadonlyMap<string, Pick<LineBalancePlanAnalysis['timeline'][number], 'start_s' | 'end_s'>>,
): PlanAssignmentDisplayRow<T>[] {
  const itemRows = rows.map(({ item }) => item);
  const pairs = parallelMachinePairs(itemRows, timeline);
  const machineByPersonKey = new Map<string, T>();
  const personKeys = new Set<string>();

  for (const [key, [person, machine]] of pairs) {
    if (key !== person.client_key || personKeys.has(key)) continue;
    machineByPersonKey.set(person.client_key, machine);
    personKeys.add(person.client_key);
  }

  const machineKeys = new Set([...machineByPersonKey.values()].map((item) => item.client_key));
  return rows
    .filter(({ item }) => !machineKeys.has(item.client_key))
    .map((row) => {
      const machineItem = machineByPersonKey.get(row.item.client_key);
      if (!machineItem) return row;
      return {
        ...row,
        machineItem,
        machineIndex: rows.find(({ item }) => item.client_key === machineItem.client_key)?.index,
      };
    });
}

export function planCumulativeCtByItemKey(
  rows: readonly {
    client_key: string;
    station_code: string | null;
    time_category: LineBalancePlanItem['time_category'];
    standard_time_s: LineBalancePlanItem['standard_time_s'];
    source_actor_kind?: LineBalancePlanItem['source_actor_kind'];
    station_operation_mode?: LineBalancePlanItem['station_operation_mode'];
  }[],
): Map<string, number | null> {
  const totalByCode = new Map<string, number>();
  const ctByItemKey = new Map<string, number | null>();
  for (const row of rows) {
    const code = row.station_code?.trim();
    const groupKey = code ? `code:${code}` : `item:${row.client_key}`;
    const rawTime = Number(row.standard_time_s);
    const rowTime = (row.station_operation_mode === 'machine_only'
      ? row.time_category === 'machine'
      : ['work', 'walk', 'wait'].includes(row.time_category ?? ''))
      && Number.isFinite(rawTime)
      && rawTime > 0
      ? rawTime
      : 0;
    const cumulativeCt = (totalByCode.get(groupKey) ?? 0) + rowTime;
    totalByCode.set(groupKey, cumulativeCt);
    ctByItemKey.set(row.client_key, cumulativeCt > 0 ? cumulativeCt : null);
  }
  return ctByItemKey;
}

export function assignPlanItemsToOperator<T extends AssignableItem>(
  items: readonly T[],
  operatorCode: string,
  selectedKeys: ReadonlySet<string>,
): { items: T[]; assignedKeys: string[] } {
  const selected = items.filter((item) => (
    isOperatorAssignablePlanItem(item)
      && (selectedKeys.size > 0 ? selectedKeys.has(item.client_key) : !item.op_code)
  ));
  const pairByKey = parallelMachinePairs(items);
  const targetKeys = new Set(selected.map((item) => item.client_key));
  for (const item of selected) {
    const pair = pairByKey.get(item.client_key);
    if (pair && pair.every((member) => selected.some((selectedItem) => selectedItem.client_key === member.client_key))) {
      pair.forEach((member) => targetKeys.add(member.client_key));
    }
  }

  const targetUnits: T[][] = [];
  const consumed = new Set<string>();
  for (const item of items) {
    if (!targetKeys.has(item.client_key) || consumed.has(item.client_key)) continue;
    const pair = pairByKey.get(item.client_key);
    const unit = pair?.filter((member) =>
      targetKeys.has(member.client_key) && isOperatorAssignablePlanItem(member)) ?? [item];
    unit.forEach((member) => consumed.add(member.client_key));
    if (unit.some((member) => member.op_code !== operatorCode)) targetUnits.push(unit);
  }
  if (targetUnits.length === 0) return { items: [...items], assignedKeys: [] };

  const changedKeys = new Set(targetUnits.flatMap((unit) => unit.map((item) => item.client_key)));
  const nextOrder = Math.max(0, ...items
    .filter((item) => item.op_code === operatorCode && !changedKeys.has(item.client_key))
    .map((item) => Number(item.op_order) || 0));
  const orderByKey = new Map<string, number>();
  targetUnits.forEach((unit, index) => {
    unit.forEach((item) => orderByKey.set(item.client_key, nextOrder + index + 1));
  });

  return {
    items: items.map((item) => {
      const order = orderByKey.get(item.client_key);
      return order === undefined ? item : { ...item, op_code: operatorCode, op_order: order };
    }),
    assignedKeys: [...changedKeys],
  };
}

export function movePlanItemWithinOperator<T extends AssignableItem>(
  items: readonly T[],
  clientKey: string,
  direction: -1 | 1,
): T[] {
  const target = items.find((item) => item.client_key === clientKey);
  if (!target?.op_code || !isOperatorAssignablePlanItem(target)) return [...items];
  const orderBlocks = [...new Set(items
    .filter((item) => item.op_code === target.op_code)
    .map((item) => Number(item.op_order)))].sort((a, b) => a - b);
  const currentIndex = orderBlocks.indexOf(Number(target.op_order));
  const nextIndex = currentIndex + direction;
  if (currentIndex < 0 || nextIndex < 0 || nextIndex >= orderBlocks.length) return [...items];

  const reorderedBlocks = [...orderBlocks];
  [reorderedBlocks[currentIndex], reorderedBlocks[nextIndex]] = [reorderedBlocks[nextIndex], reorderedBlocks[currentIndex]];
  const nextOrderByBlock = new Map(reorderedBlocks.map((order, index) => [order, index + 1]));
  return items.map((item) => {
    if (item.op_code !== target.op_code) return item;
    const nextOrder = nextOrderByBlock.get(Number(item.op_order));
    return nextOrder === undefined ? item : { ...item, op_order: nextOrder };
  });
}

export function groupPlanIssues(issues: LineBalancePlanAnalysis['issues']): PlanIssueGroup[] {
  const groups = new Map<string, PlanIssueGroup & { occurrences: number }>();
  for (const issue of issues) {
    const group = groups.get(issue.code) ?? {
      code: issue.code,
      label: ISSUE_LABELS[issue.code] ?? issue.message,
      count: 0,
      itemIds: [],
      occurrences: 0,
    };
    group.occurrences += 1;
    group.itemIds = [...new Set([...group.itemIds, ...issue.item_ids])];
    group.count = group.itemIds.length || group.occurrences;
    groups.set(issue.code, group);
  }
  return [...groups.values()].map(({ occurrences: _occurrences, ...group }) => group);
}
