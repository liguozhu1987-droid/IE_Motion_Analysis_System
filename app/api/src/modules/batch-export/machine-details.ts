import ExcelJS from 'exceljs';

export interface MachineDetailRow {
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
}

interface MachineDetailElement {
  seq?: unknown;
  type?: unknown;
  desc?: unknown;
  wait_mode?: unknown;
  machine_desc?: unknown;
  machine_start_ms?: unknown;
  machine_end_ms?: unknown;
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function machineDetailFromElement(input: {
  stationCode: string;
  stationName: string;
  cycleNo?: number | null;
  element: MachineDetailElement;
}): MachineDetailRow | null {
  const machineDescription = String(input.element.machine_desc ?? '').trim();
  const machineStartMs = nullableNumber(input.element.machine_start_ms);
  const machineEndMs = nullableNumber(input.element.machine_end_ms);
  if (!machineDescription && machineStartMs === null && machineEndMs === null) return null;

  return {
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
  };
}

export function addMachineDetailsWorksheet(
  workbook: ExcelJS.Workbook,
  rows: MachineDetailRow[],
  sheetName = '设备并行明细',
): ExcelJS.Worksheet {
  const ws = workbook.addWorksheet(sheetName);
  const lastColumn = 11;
  ws.columns = [
    { width: 14 }, { width: 22 }, { width: 10 }, { width: 10 }, { width: 16 },
    { width: 36 }, { width: 16 }, { width: 36 }, { width: 16 }, { width: 16 }, { width: 18 },
  ];
  ws.mergeCells(1, 1, 1, lastColumn);
  ws.getCell(1, 1).value = '设备自主运行辅助明细';
  ws.getCell(1, 1).font = { name: 'Microsoft YaHei', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getCell(1, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5D6C' } };
  ws.getCell(1, 1).alignment = { vertical: 'middle' };
  ws.getRow(1).height = 26;

  ws.mergeCells(2, 1, 2, lastColumn);
  ws.getCell(2, 1).value =
    '设备区间为与人员动作并行的辅助记录；不加入人员负荷或工位 CT。历史“机器自动”类别沿用原有统计口径。';
  ws.getCell(2, 1).alignment = { wrapText: true, vertical: 'middle' };
  ws.getCell(2, 1).font = { name: 'Microsoft YaHei', size: 10, color: { argb: 'FF4B5563' } };
  ws.getRow(2).height = 30;

  const validDurations = rows
    .map((row) => row.machineStartMs !== null && row.machineEndMs !== null
      && row.machineEndMs > row.machineStartMs
      ? (row.machineEndMs - row.machineStartMs) / 1000
      : null)
    .filter((duration): duration is number => duration !== null);
  ws.getCell(3, 1).value = '设备区间数';
  ws.getCell(3, 2).value = rows.length;
  ws.getCell(3, 4).value = '辅助运行总时长(s)';
  ws.getCell(3, 5).value = Math.round(validDurations.reduce((sum, duration) => sum + duration, 0) * 1000) / 1000;
  for (const cell of [ws.getCell(3, 1), ws.getCell(3, 4)]) {
    cell.font = { name: 'Microsoft YaHei', bold: true, color: { argb: 'FF2F5D6C' } };
  }
  ws.getCell(3, 5).numFmt = '0.000';

  const headers = [
    '工位编码', '工位名称', '循环号', '动作序号', '人员动作类型', '人员作业内容',
    '等待时人员状态', '设备作业内容', '设备起点(s)', '设备止点(s)', '设备运行时长(s)',
  ];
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
    const values = [
      detail.stationCode,
      detail.stationName,
      detail.cycleNo ?? '未分循环',
      detail.seq || '—',
      detail.personType || '—',
      detail.personDescription || '—',
      detail.waitMode === 'must_attend' ? '必须守候' : detail.waitMode === 'free_to_leave' ? '可离岗' : '—',
      detail.machineDescription || '—',
      detail.machineStartMs === null ? '—' : detail.machineStartMs / 1000,
      detail.machineEndMs === null ? '—' : detail.machineEndMs / 1000,
      duration === null ? '—' : Math.round(duration * 1000) / 1000,
    ];
    const row = ws.getRow(index + 6);
    row.values = values;
    row.height = 30;
    row.eachCell((cell, column) => {
      cell.font = { name: 'Microsoft YaHei', size: 10, color: { argb: 'FF1E272D' } };
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFD8D5CC' } } };
      if (column >= 9) cell.numFmt = '0.000';
    });
  });

  if (rows.length === 0) {
    ws.mergeCells(6, 1, 6, lastColumn);
    ws.getCell(6, 1).value = '当前导出范围没有已记录的设备运行区间。';
    ws.getCell(6, 1).alignment = { vertical: 'middle' };
  } else {
    ws.autoFilter = `A5:K${rows.length + 5}`;
  }
  ws.views = [{ state: 'frozen', ySplit: 5 }];
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  return ws;
}
