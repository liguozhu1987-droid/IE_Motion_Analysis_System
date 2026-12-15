import ExcelJS from 'exceljs';
import { stripVaMarker } from '../../core/shared/util';
import type { ExportAction } from './adopted-measures';
import type { TimeBucket } from './time-buckets';
import { addMachineDetailsWorksheet, type MachineDetailRow } from './machine-details';

const DATA_START_ROW = 6;
const FORMULA_LAST_ROW = 10001;
const ROUTES = new Set(['手指', '手腕', '前臂', '小臂', '大臂', '肩', '躯干', '眼', '头', '腿', '脚']);

export interface VaTemplateAction extends ExportAction {
  measures: string[];
  machineDurationS?: number;
}

export interface VaTemplateNote {
  stationCode: string;
  stationName: string;
  desc: string;
  text: string;
}

export interface VaTemplateWorkbookModel {
  program: string;
  lineName: string;
  preparedBy: string;
  exportedAt: Date;
  actions: VaTemplateAction[];
  notes: VaTemplateNote[];
  machineDetails?: MachineDetailRow[];
}

export function routeFromDescription(description: string): string {
  let text = stripVaMarker(String(description ?? '')).trim();
  const suffix = /[（(]([^（）()]{1,4})[)）]\s*$/.exec(text);
  let route = suffix?.[1]?.trim() ?? '';
  if (!route) {
    const commaSuffix = /[，,]\s*(手指|手腕|前臂|小臂|大臂|肩|躯干|眼|头|腿|脚)\s*$/.exec(text);
    route = commaSuffix?.[1] ?? '';
  }
  if (!ROUTES.has(route)) return '';
  return route === '前臂' ? '小臂' : route;
}

function categoryLabel(action: VaTemplateAction): string {
  if (action.timeBucket === 'machine') return 'Machine';
  if (action.vaClass === 'VA') return 'VA';
  if (action.vaClass === 'RNVA') return 'N-VA but';
  if (action.vaClass === 'NVA') return 'N-VA';
  return '';
}

function totalByCategory(actions: VaTemplateAction[], category: string, timeBucket: TimeBucket): number {
  return actions.reduce((sum, action) =>
    sum + (action.timeBucket === timeBucket && categoryLabel(action) === category ? Number(action.durS) || 0 : 0), 0);
}

function sumBucket(actions: VaTemplateAction[], timeBucket: TimeBucket): number {
  return actions.reduce((sum, action) =>
    sum + (action.timeBucket === timeBucket ? Number(action.durS) || 0 : 0), 0);
}

function sumMachineTime(actions: VaTemplateAction[]): number {
  return actions.reduce((sum, action) =>
    sum + (action.timeBucket === 'machine'
      ? Number(action.durS) || 0
      : Number(action.machineDurationS) || 0), 0);
}

function setFormula(ws: ExcelJS.Worksheet, address: string, formula: string, result: number | string) {
  ws.getCell(address).value = { formula, result };
}

function cloneStyle(source: ExcelJS.Cell, target: ExcelJS.Cell) {
  target.style = JSON.parse(JSON.stringify(source.style)) as ExcelJS.Style;
}

function ensureDataRowFormat(ws: ExcelJS.Worksheet, rowNumber: number) {
  const sample = ws.getRow(DATA_START_ROW);
  const row = ws.getRow(rowNumber);
  for (let column = 1; column <= 14; column += 1) {
    cloneStyle(sample.getCell(column), row.getCell(column));
  }
  row.height = sample.height;
  if (!ws.getCell(rowNumber, 2).isMerged) ws.mergeCells(rowNumber, 2, rowNumber, 3);
  if (!ws.getCell(rowNumber, 4).isMerged) ws.mergeCells(rowNumber, 4, rowNumber, 5);

  for (const column of ['K', 'L']) {
    const target = ws.getCell(`${column}${rowNumber}`);
    const source = ws.getCell(`${column}${DATA_START_ROW}`).dataValidation;
    if (source && !target.dataValidation) {
      target.dataValidation = JSON.parse(JSON.stringify(source)) as ExcelJS.DataValidation;
    }
  }
  const selectCell = ws.getCell(rowNumber, 14);
  if (!selectCell.value) {
    selectCell.value = { formula: `IF(A${rowNumber}="","1","")` };
  }
}

export async function buildVaTemplateWorkbook(
  templatePath: string,
  model: VaTemplateWorkbookModel,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(templatePath);
  const expectedSheets = ['VA N-VA Define', 'VA Template'];
  if (workbook.worksheets.map((sheet) => sheet.name).join('|') !== expectedSheets.join('|')) {
    throw new Error('Company workbook must contain exactly the original VA N-VA Define and VA Template worksheets');
  }
  const ws = workbook.getWorksheet('VA Template');
  if (!ws) throw new Error('Company workbook is missing the VA Template worksheet');
  ws.getColumn(13).width = 50;
  const totalRows = model.actions.length + model.notes.length;
  if (totalRows > FORMULA_LAST_ROW - DATA_START_ROW + 1) {
    throw new Error(`Export row count exceeds template formula capacity (${FORMULA_LAST_ROW - DATA_START_ROW + 1})`);
  }

  ws.getCell('A4').value = model.program;
  ws.getCell('B4').value = model.lineName;
  ws.getCell('D4').value = model.preparedBy;
  ws.getCell('F4').value = model.exportedAt;

  const clearThrough = Math.max(ws.rowCount, DATA_START_ROW + totalRows - 1);
  for (let rowNumber = DATA_START_ROW; rowNumber <= clearThrough; rowNumber += 1) {
    for (const column of [1, 2, 4, 6, 7, 8, 9, 10, 11, 12, 13]) {
      ws.getCell(rowNumber, column).value = null;
    }
  }

  const firstExtendedRow = 338;
  model.actions.forEach((action, index) => {
    const rowNumber = DATA_START_ROW + index;
    if (rowNumber >= firstExtendedRow) ensureDataRowFormat(ws, rowNumber);
    ws.getCell(rowNumber, 1).value = action.stationCode;
    ws.getCell(rowNumber, 2).value = action.stationName;
    ws.getCell(rowNumber, 4).value = stripVaMarker(action.desc);
    ws.getCell(rowNumber, 6).value = routeFromDescription(action.desc);
    const duration = Number(action.durS);
    const seconds = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const timeColumn: Record<TimeBucket, number> = { manual: 7, machine: 8, walk: 9, wait: 10 };
    if (seconds > 0) ws.getCell(rowNumber, timeColumn[action.timeBucket]).value = seconds;
    const machineDuration = Number(action.machineDurationS);
    if (action.timeBucket !== 'machine' && Number.isFinite(machineDuration) && machineDuration > 0) {
      ws.getCell(rowNumber, 8).value = machineDuration;
    }
    const category = categoryLabel(action);
    if (category) ws.getCell(rowNumber, 11).value = category;
    if (action.measures.length > 0) {
      ws.getCell(rowNumber, 12).value = 'Y';
      const actionText = [...new Set(action.measures)].join('\n');
      if (actionText.length > 32767) throw new Error(`Action row ${rowNumber} exceeds Excel's cell text limit`);
      const cell = ws.getCell(rowNumber, 13);
      cell.value = actionText;
      cell.alignment = { ...cell.alignment, vertical: 'top', wrapText: true };
    }
  });

  model.notes.forEach((note, index) => {
    const rowNumber = DATA_START_ROW + model.actions.length + index;
    if (rowNumber >= 338) ensureDataRowFormat(ws, rowNumber);
    ws.getCell(rowNumber, 1).value = note.stationCode;
    ws.getCell(rowNumber, 2).value = note.stationName;
    ws.getCell(rowNumber, 4).value = note.desc;
    if (note.text.length > 32767) throw new Error(`Unmatched record row ${rowNumber} exceeds Excel's cell text limit`);
    const cell = ws.getCell(rowNumber, 13);
    cell.value = note.text;
    cell.alignment = { ...cell.alignment, vertical: 'top', wrapText: true };
  });

  const va = totalByCategory(model.actions, 'VA', 'manual');
  const rnva = totalByCategory(model.actions, 'N-VA but', 'manual')
    + totalByCategory(model.actions, 'N-VA but', 'wait');
  const nva = totalByCategory(model.actions, 'N-VA', 'manual')
    + sumBucket(model.actions, 'walk')
    + totalByCategory(model.actions, 'N-VA', 'wait');
  const machine = sumMachineTime(model.actions);
  const denominator = va + rnva + nva;
  const formulaLastRow = FORMULA_LAST_ROW;
  setFormula(ws, 'G4', `IF(SUM($G$6:$G$${formulaLastRow})=0,"",SUMIF($K$6:$K$${formulaLastRow},"VA",$G$6:$G$${formulaLastRow}))`, va || '');
  setFormula(ws, 'H4', `IF(SUM($G$6:$G$${formulaLastRow})=0,"",SUMIF($K$6:$K$${formulaLastRow},"N-VA but",$G$6:$G$${formulaLastRow})+SUMIF($K$6:$K$${formulaLastRow},"N-VA but",$J$6:$J$${formulaLastRow}))`, rnva || '');
  setFormula(ws, 'I4', `IF(SUM($G$6:$G$${formulaLastRow})=0,"",SUMIF($K$6:$K$${formulaLastRow},"N-VA",$G$6:$G$${formulaLastRow})+SUM($I$6:$I$${formulaLastRow})+SUMIF($K$6:$K$${formulaLastRow},"N-VA",$J$6:$J$${formulaLastRow}))`, nva || '');
  setFormula(ws, 'J4', `IF(SUM($H$6:$H$${formulaLastRow})=0,"",SUM($H$6:$H$${formulaLastRow}))`, machine || '');
  setFormula(ws, 'K4', 'IF(SUM($G$4:$I$4)=0,"",$G$4/SUM($G$4:$I$4))', denominator ? va / denominator : '');
  setFormula(ws, 'L4', 'IF(SUM($G$4:$I$4)=0,"",$I$4/SUM($G$4:$I$4))', denominator ? nva / denominator : '');
  setFormula(ws, 'M4', 'IF(SUM($G$4:$I$4)=0,"",$H$4/SUM($G$4:$I$4))', denominator ? rnva / denominator : '');

  if (model.machineDetails?.length) {
    addMachineDetailsWorksheet(workbook, model.machineDetails);
  }
  workbook.calcProperties.fullCalcOnLoad = true;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
