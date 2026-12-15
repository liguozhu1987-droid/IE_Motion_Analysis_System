import ExcelJS from 'exceljs';
import type { Element } from '../../entities/element.entity';
import { machineIntervalSeconds } from '../line-balance-planning/plan-source-activities';

type MachineTimeSource = Pick<
  Element,
  'element_id' | 'actor_kind' | 'dur_s' | 'machine_desc' | 'machine_start_ms' | 'machine_end_ms'
> & {
  machine_interval_s?: number | null;
  sample_element_ids?: string[];
};

export interface MachineDetailRow {
  recordType: '人员附属设备区间' | '独立设备主体';
  stationCode: string;
  stationName: string;
  cycleNo: number | null;
  seq: number;
  personType: string;
  personDescription: string;
  waitMode: string | null;
  machineDescription: string;
  machineStartMs: number | null;
  machineEndMs: number | null;
  machineDurationSeconds: number | null;
  sampleNormalized: boolean;
}

interface MachineDetailElement {
  actor_kind?: unknown;
  seq?: unknown;
  type?: unknown;
  desc?: unknown;
  wait_mode?: unknown;
  machine_desc?: unknown;
  machine_start_ms?: unknown;
  machine_end_ms?: unknown;
  machine_interval_s?: unknown;
  dur_s?: unknown;
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function machineTimeBySampleElementId(sources: MachineTimeSource[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const source of sources) {
    const duration = source.machine_interval_s ?? machineIntervalSeconds(source);
    if (duration === null || !Number.isFinite(duration) || duration <= 0) continue;
    for (const elementId of source.sample_element_ids ?? [source.element_id]) {
      result.set(String(elementId), duration);
    }
  }
  return result;
}

export function machineTimeForAction(
  action: { element_id?: string; sample_element_ids?: string[] },
  timeBySampleElementId: Map<string, number>,
): number | undefined {
  const elementIds = action.sample_element_ids?.length
    ? action.sample_element_ids
    : action.element_id ? [action.element_id] : [];
  return elementIds.map((elementId) => timeBySampleElementId.get(String(elementId)))
    .find((duration): duration is number => duration !== undefined);
}

export function machineDetailFromElement(input: {
  stationCode: string;
  stationName: string;
  cycleNo?: number | null;
  element: MachineDetailElement;
}): MachineDetailRow | null {
  if (input.element.actor_kind === 'machine') return null;
  const machineDescription = String(input.element.machine_desc ?? '').trim();
  const machineStartMs = nullableNumber(input.element.machine_start_ms);
  const machineEndMs = nullableNumber(input.element.machine_end_ms);
  if (!machineDescription && machineStartMs === null && machineEndMs === null) return null;

  return {
    recordType: '人员附属设备区间',
    stationCode: input.stationCode,
    stationName: input.stationName,
    cycleNo: input.cycleNo ?? null,
    seq: Number(input.element.seq) || 0,
    personType: String(input.element.type ?? ''),
    personDescription: String(input.element.desc ?? ''),
    waitMode: input.element.wait_mode == null ? null : String(input.element.wait_mode),
    machineDescription,
    machineStartMs,
    machineEndMs,
    machineDurationSeconds: machineStartMs !== null && machineEndMs !== null && machineEndMs > machineStartMs
      ? (machineEndMs - machineStartMs) / 1000
      : null,
    sampleNormalized: false,
  };
}

export function machineActorDetailFromElement(input: {
  stationCode: string;
  stationName: string;
  element: MachineDetailElement;
}): MachineDetailRow | null {
  if (input.element.actor_kind !== 'machine') return null;
  const duration = nullableNumber(input.element.machine_interval_s ?? input.element.dur_s);
  if (duration === null || duration <= 0) return null;

  return {
    recordType: '独立设备主体',
    stationCode: input.stationCode,
    stationName: input.stationName,
    cycleNo: null,
    seq: Number(input.element.seq) || 0,
    personType: '',
    personDescription: '',
    waitMode: null,
    machineDescription: String(input.element.desc ?? '').trim(),
    machineStartMs: null,
    machineEndMs: null,
    machineDurationSeconds: duration,
    sampleNormalized: input.element.machine_interval_s !== null
      && input.element.machine_interval_s !== undefined,
  };
}

export function addMachineDetailsWorksheet(
  workbook: ExcelJS.Workbook,
  rows: MachineDetailRow[],
  sheetName = '设备并行明细',
): ExcelJS.Worksheet {
  const ws = workbook.addWorksheet(sheetName);
  const hasIndependentMachineRows = rows.some((row) => row.recordType === '独立设备主体');
  const lastColumn = hasIndependentMachineRows ? 12 : 11;
  ws.columns = [
    { width: 14 }, { width: 22 }, { width: 10 }, { width: 10 }, { width: 16 },
    { width: 36 }, { width: 16 }, { width: 36 }, { width: 16 }, { width: 16 }, { width: 18 }, { width: 26 },
  ].slice(0, lastColumn);
  ws.mergeCells(1, 1, 1, lastColumn);
  ws.getCell(1, 1).value = hasIndependentMachineRows ? '设备运行明细' : '设备自主运行辅助明细';
  ws.getCell(1, 1).font = { name: 'Microsoft YaHei', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getCell(1, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5D6C' } };
  ws.getCell(1, 1).alignment = { vertical: 'middle' };
  ws.getRow(1).height = 26;

  ws.mergeCells(2, 1, 2, lastColumn);
  ws.getCell(2, 1).value = hasIndependentMachineRows
    ? '纯设备主体按有效循环样本归一后计入工位 CT；人机联合设备区间只作记录，不计入工位 CT/人员负荷/VA-NVA 分母。历史“机器自动”类别沿用原口径。'
    : '设备区间为与人员动作并行的辅助记录；不加入人员负荷或工位 CT。历史“机器自动”类别沿用原有统计口径。';
  ws.getCell(2, 1).alignment = { wrapText: true, vertical: 'middle' };
  ws.getCell(2, 1).font = { name: 'Microsoft YaHei', size: 10, color: { argb: 'FF4B5563' } };
  ws.getRow(2).height = 30;

  const validDurations = rows
    .filter((row) => row.recordType !== '独立设备主体')
    .map((row) => {
      if (Number.isFinite(row.machineDurationSeconds)) return row.machineDurationSeconds;
      return row.machineStartMs !== null && row.machineEndMs !== null && row.machineEndMs > row.machineStartMs
        ? (row.machineEndMs - row.machineStartMs) / 1000
        : null;
    })
    .filter((duration): duration is number => duration !== null && Number.isFinite(duration));
  ws.getCell(3, 1).value = hasIndependentMachineRows ? '设备明细行数' : '设备区间数';
  ws.getCell(3, 2).value = rows.length;
  ws.getCell(3, 4).value = hasIndependentMachineRows ? '并行区间总时长(s)' : '辅助运行总时长(s)';
  ws.getCell(3, 5).value = Math.round(validDurations.reduce((sum, duration) => sum + duration, 0) * 1000) / 1000;
  for (const cell of [ws.getCell(3, 1), ws.getCell(3, 4)]) {
    cell.font = { name: 'Microsoft YaHei', bold: true, color: { argb: 'FF2F5D6C' } };
  }
  ws.getCell(3, 5).numFmt = '0.000';

  const headers = [
    '工位编码', '工位名称', hasIndependentMachineRows ? '循环号/口径' : '循环号', '动作序号',
    '人员动作类型', '人员作业内容', '等待时人员状态', '设备作业内容', '设备起点(s)', '设备止点(s)', '设备运行时长(s)',
  ];
  if (hasIndependentMachineRows) headers.push('设备记录类型/时间口径');
  const headerRow = ws.getRow(5);
  headerRow.values = headers;
  headerRow.height = 30;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Microsoft YaHei', bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5D6C' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });

  rows.forEach((detail, index) => {
    const duration = detail.machineStartMs !== null && detail.machineEndMs !== null
      && detail.machineEndMs > detail.machineStartMs
      ? (detail.machineEndMs - detail.machineStartMs) / 1000
      : null;
    const values: Array<string | number> = [
      detail.stationCode,
      detail.stationName,
      detail.recordType === '独立设备主体'
        ? detail.sampleNormalized ? '样本归一' : '原始记录'
        : detail.cycleNo ?? '未分循环',
      detail.seq || '—',
      detail.personType || '—',
      detail.personDescription || '—',
      detail.waitMode === 'must_attend' ? '必须守候' : detail.waitMode === 'free_to_leave' ? '可离岗' : '—',
      detail.machineDescription || '—',
      detail.machineStartMs === null ? '—' : detail.machineStartMs / 1000,
      detail.machineEndMs === null ? '—' : detail.machineEndMs / 1000,
      detail.machineDurationSeconds == null
        ? duration === null ? '—' : Math.round(duration * 1000) / 1000
        : Math.round(detail.machineDurationSeconds * 1000) / 1000,
    ];
    if (hasIndependentMachineRows) {
      values.push(`${detail.recordType ?? '人员附属设备区间'}${detail.recordType === '独立设备主体'
        ? detail.sampleNormalized ? ' · 样本归一' : ' · 原始记录'
        : ''}`);
    }
    const row = ws.getRow(index + 6);
    row.values = values;
    row.height = 30;
    row.eachCell((cell, column) => {
      cell.font = { name: 'Microsoft YaHei', size: 10, color: { argb: 'FF1E272D' } };
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFD8D5CC' } } };
      if (column >= 9 && column <= 11) cell.numFmt = '0.000';
    });
  });

  if (rows.length === 0) {
    ws.mergeCells(6, 1, 6, lastColumn);
    ws.getCell(6, 1).value = hasIndependentMachineRows
      ? '当前导出范围没有可导出的设备记录。'
      : '当前导出范围没有已记录的设备运行区间。';
    ws.getCell(6, 1).alignment = { vertical: 'middle' };
  } else {
    ws.autoFilter = `A5:${hasIndependentMachineRows ? 'L' : 'K'}${rows.length + 5}`;
  }
  ws.views = [{ state: 'frozen', ySplit: 5 }];
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  return ws;
}
