import ExcelJS from 'exceljs';
import { stripVaMarker } from '../../core/shared/util';
import { routeFromDescription } from './va-template-workbook';
import type { TimeBucket } from './time-buckets';

const SOURCE_SHEET = '动作分析表';
const HEADER_LAST_ROW = 8;
const DATA_START_ROW = 9;
const SAMPLE_DATA_ROW = 9;
const SAMPLE_LAST_ROW = 58;
const COLUMN_COUNT = 18;

export interface LcaAction {
  seq: number;
  desc: string;
  durS: number;
  timeBucket: TimeBucket;
  hand: string;
  type: string;
  measures: string[];
  /** ECRSA 字母，去重后拼接；无措施为空 */
  ecrs: string;
  eliminated: boolean;
  afterDurS: number;
}

export interface LcaNote {
  measures: string;
  ecrs: string;
}

export interface LcaStationModel {
  sheetName: string;
  stationCode: string;
  stationName: string;
  program: string;
  lineName: string;
  preparedBy: string;
  exportedAt: Date;
  actions: LcaAction[];
  notes: LcaNote[];
}

export interface LcaWorkbookModel {
  stations: LcaStationModel[];
}

interface TopCounts {
  actions: number;
  walk: number;
  turn: number;
  bend: number;
  handover: number;
}

function clone<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return new Date(value.getTime()) as unknown as T;
  if (typeof value === 'object') return JSON.parse(JSON.stringify(value)) as T;
  return value;
}

function columnWidth(ws: ExcelJS.Worksheet, from: number, to: number): number {
  let total = 0;
  for (let column = from; column <= to; column += 1) {
    total += Number(ws.getColumn(column).width ?? ws.properties.defaultColWidth ?? 10.71);
  }
  return total;
}

function displayUnits(text: string): number {
  let units = 0;
  for (const char of String(text)) {
    units += char.charCodeAt(0) > 0xff ? 2 : 1;
  }
  return units;
}

function textLines(text: string | null | undefined, width: number): number {
  if (!text) return 1;
  const charsPerLine = Math.max(6, width);
  return String(text).split('\n').reduce((sum, line) => {
    return sum + Math.max(1, Math.ceil(displayUnits(line) / charsPerLine));
  }, 0);
}

function rowHeight(desc: string, measures: string, afterDesc: string, ws: ExcelJS.Worksheet): number {
  const lines = Math.max(
    textLines(desc, columnWidth(ws, 2, 4) - 1),
    textLines(measures, columnWidth(ws, 9, 12) - 1),
    textLines(afterDesc, columnWidth(ws, 13, 15) - 1),
    1,
  );
  return Math.min(200, Math.max(15.75, 15.6 * lines));
}

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function countHandover(actions: LcaAction[]): number {
  let count = 0;
  let previous = '';
  for (const action of actions) {
    const hand = String(action.hand ?? '').toUpperCase();
    if (hand !== 'L' && hand !== 'R') continue;
    if (previous && previous !== hand) count += 1;
    previous = hand;
  }
  return count;
}

function topCounts(actions: LcaAction[]): TopCounts {
  return {
    actions: actions.length,
    walk: actions.filter((action) => action.timeBucket === 'walk').length,
    turn: actions.filter((action) => String(action.type).includes('转身')).length,
    bend: actions.filter((action) => String(action.type).includes('弯腰')).length,
    handover: countHandover(actions),
  };
}

function setFormula(ws: ExcelJS.Worksheet, address: string, formula: string, result: number | string) {
  ws.getCell(address).value = { formula, result };
}

function endRowOfMerge(ref: string): number {
  const end = ref.includes(':') ? ref.split(':')[1] : ref;
  const match = /\d+/.exec(end);
  return match ? Number(match[0]) : 0;
}

function uniqueSheetName(base: string, used: Set<string>): string {
  const cleaned = String(base ?? '').replace(/[\\/*?:[\]]/g, '_').replace(/^'+|'+$/g, '').trim().slice(0, 31);
  const root = cleaned || '工位';
  let candidate = root;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const marker = `-${suffix}`;
    candidate = `${root.slice(0, 31 - marker.length)}${marker}`;
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function copyRowStyle(source: ExcelJS.Row, target: ExcelJS.Row) {
  target.height = source.height;
  for (let column = 1; column <= COLUMN_COUNT; column += 1) {
    target.getCell(column).style = clone(source.getCell(column).style);
  }
}

function copyFullRow(source: ExcelJS.Row, target: ExcelJS.Row) {
  target.height = source.height;
  for (let column = 1; column <= COLUMN_COUNT; column += 1) {
    const sourceCell = source.getCell(column);
    const targetCell = target.getCell(column);
    targetCell.value = clone(sourceCell.value);
    targetCell.style = clone(sourceCell.style);
    if (sourceCell.dataValidation) targetCell.dataValidation = clone(sourceCell.dataValidation);
  }
}

function copyFrame(source: ExcelJS.Worksheet, target: ExcelJS.Worksheet, dataLast: number, headerMerges: string[]) {
  target.properties = clone(source.properties);
  target.views = clone(source.views);
  target.pageSetup = clone(source.pageSetup);
  target.pageSetup.printArea = `A7:R${Math.max(HEADER_LAST_ROW, dataLast)}`;
  target.headerFooter = clone(source.headerFooter);
  target.autoFilter = clone(source.autoFilter);
  for (let column = 1; column <= COLUMN_COUNT; column += 1) {
    const width = source.getColumn(column).width;
    if (width !== undefined) target.getColumn(column).width = width;
  }
  for (let row = 1; row <= HEADER_LAST_ROW; row += 1) {
    copyFullRow(source.getRow(row), target.getRow(row));
  }
  for (const ref of headerMerges) {
    try {
      target.mergeCells(ref);
    } catch {
      // 合并区域损坏时保留单元格内容，不让整张表导出失败
    }
  }
}

function copyConditionalFormatting(source: ExcelJS.Worksheet, target: ExcelJS.Worksheet, dataLast: number) {
  const formattings = (source.model as unknown as {
    conditionalFormattings?: ExcelJS.ConditionalFormattingOptions[];
  }).conditionalFormattings ?? [];
  for (const formatting of formattings) {
    const match = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(formatting.ref);
    if (!match) continue;
    const startRow = Number(match[2]);
    const endRow = Number(match[4]);
    if (startRow < DATA_START_ROW || endRow > SAMPLE_LAST_ROW) continue;
    target.addConditionalFormatting({
      ref: `${match[1]}${startRow}:${match[3]}${Math.max(dataLast, startRow)}`,
      rules: clone(formatting.rules) as ExcelJS.ConditionalFormattingRule[],
    });
  }
}

function addLogo(source: ExcelJS.Worksheet, target: ExcelJS.Worksheet) {
  const image = source.getImages()[0];
  if (!image) return;
  target.addImage(Number(image.imageId), {
    tl: image.range.tl,
    br: image.range.br,
    editAs: 'oneCell',
  });
}

function setAfterDivider(target: ExcelJS.Worksheet, rowNumber: number) {
  const measures = target.getCell(rowNumber, 12);
  const afterDescription = target.getCell(rowNumber, 13);
  const divider = { ...measures.border.right, style: 'thin' as const };
  measures.border = { ...measures.border, right: divider };
  afterDescription.border = { ...afterDescription.border, left: divider };
}

function mergeDataRow(target: ExcelJS.Worksheet, rowNumber: number) {
  target.mergeCells(rowNumber, 2, rowNumber, 4);
  target.mergeCells(rowNumber, 9, rowNumber, 12);
  target.mergeCells(rowNumber, 13, rowNumber, 15);
  setAfterDivider(target, rowNumber);
}

function writeHeader(target: ExcelJS.Worksheet, station: LcaStationModel, dataLast: number, counts: TopCounts, afterCounts: TopCounts) {
  target.getCell('E2').value = '01';
  target.getCell('N2').value = station.program;
  target.getCell('O2').value = station.lineName;
  target.getCell('P2').value = station.stationCode;
  target.getCell('Q2').value = station.preparedBy;
  target.getCell('R2').value = station.exportedAt;

  const beforeManual = station.actions.reduce((sum, action) =>
    sum + (action.timeBucket === 'machine' ? 0 : Number(action.durS) || 0), 0);
  const beforeMachine = station.actions.reduce((sum, action) =>
    sum + (action.timeBucket === 'machine' ? Number(action.durS) || 0 : 0), 0);
  const afterManual = station.actions.reduce((sum, action) =>
    sum + (action.eliminated || action.timeBucket === 'machine' ? 0 : Number(action.afterDurS) || 0), 0);
  const afterMachine = station.actions.reduce((sum, action) =>
    sum + (action.eliminated || action.timeBucket !== 'machine' ? 0 : Number(action.afterDurS) || 0), 0);

  setFormula(target, 'C4', `IF(SUM(F${DATA_START_ROW}:F${dataLast})=0,"0",SUM(F${DATA_START_ROW}:F${dataLast}))`, beforeManual > 0 ? round2(beforeManual) : '0');
  setFormula(target, 'D4', `IF(SUM(G${DATA_START_ROW}:G${dataLast})=0,"0",SUM(G${DATA_START_ROW}:G${dataLast}))`, beforeMachine > 0 ? round2(beforeMachine) : '0');
  setFormula(target, 'E4', 'IF(SUM(C4:D4)=0,"0",SUM(C4:D4))', beforeManual + beforeMachine > 0 ? round2(beforeManual + beforeMachine) : '0');
  setFormula(target, 'C5', `IF(SUM(Q${DATA_START_ROW}:Q${dataLast})=0,"0",SUM(Q${DATA_START_ROW}:Q${dataLast}))`, afterManual > 0 ? round2(afterManual) : '0');
  setFormula(target, 'D5', `IF(SUM(R${DATA_START_ROW}:R${dataLast})=0,"0",SUM(R${DATA_START_ROW}:R${dataLast}))`, afterMachine > 0 ? round2(afterMachine) : '0');
  setFormula(target, 'E5', 'IF(SUM(C5:D5)=0,"0",SUM(C5:D5))', afterManual + afterMachine > 0 ? round2(afterManual + afterMachine) : '0');
  setFormula(target, 'C6', 'IF(SUM(C4:C5)=0,"",C5-C4)',
    beforeManual + afterManual > 0 ? round2(afterManual - beforeManual) : '');
  setFormula(target, 'D6', 'IF(SUM(D4:D5)=0,"",D5-D4)',
    beforeMachine + afterMachine > 0 ? round2(afterMachine - beforeMachine) : '');
  setFormula(target, 'E6', 'IF(SUM(E4:E5)=0,"",E5-E4)',
    beforeManual + beforeMachine + afterManual + afterMachine > 0
      ? round2(afterManual + afterMachine - beforeManual - beforeMachine) : '');

  target.getCell('N4').value = counts.actions;
  target.getCell('O4').value = counts.walk;
  target.getCell('P4').value = counts.turn;
  target.getCell('Q4').value = counts.bend;
  target.getCell('R4').value = counts.handover;
  target.getCell('N5').value = afterCounts.actions;
  target.getCell('O5').value = afterCounts.walk;
  target.getCell('P5').value = afterCounts.turn;
  target.getCell('Q5').value = afterCounts.bend;
  target.getCell('R5').value = afterCounts.handover;

  setFormula(target, 'N6', 'IF(SUM(N4:N5)=0,"",N5-N4)',
    counts.actions + afterCounts.actions > 0 ? afterCounts.actions - counts.actions : '');
  setFormula(target, 'O6', 'IF(SUM(O4:O5)=0,"",O5-O4)',
    counts.walk + afterCounts.walk > 0 ? afterCounts.walk - counts.walk : '');
  setFormula(target, 'P6', 'IF(SUM(P4:P5)=0,"",P5-P4)',
    counts.turn + afterCounts.turn > 0 ? afterCounts.turn - counts.turn : '');
  setFormula(target, 'Q6', 'IF(SUM(Q4:Q5)=0,"",Q5-Q4)',
    counts.bend + afterCounts.bend > 0 ? afterCounts.bend - counts.bend : '');
  setFormula(target, 'R6', 'IF(SUM(R4:R5)=0,"",R5-R4)',
    counts.handover + afterCounts.handover > 0 ? afterCounts.handover - counts.handover : '');
}

function writeActionRow(target: ExcelJS.Worksheet, rowNumber: number, index: number, action: LcaAction) {
  const desc = stripVaMarker(action.desc);
  const route = routeFromDescription(action.desc);
  const measures = [...new Set(action.measures)].join('\n');
  const duration = round2(action.durS);
  const afterDuration = round2(action.afterDurS);

  target.getCell(rowNumber, 1).value = index + 1;
  target.getCell(rowNumber, 2).value = desc || null;
  target.getCell(rowNumber, 5).value = route || null;
  if (duration > 0) {
    if (action.timeBucket === 'machine') target.getCell(rowNumber, 7).value = duration;
    else target.getCell(rowNumber, 6).value = duration;
  }
  target.getCell(rowNumber, 8).value = action.ecrs || '-';
  if (measures) target.getCell(rowNumber, 9).value = measures;
  if (!action.eliminated) {
    target.getCell(rowNumber, 13).value = desc || null;
    target.getCell(rowNumber, 16).value = route || null;
    if (action.timeBucket === 'machine') target.getCell(rowNumber, 18).value = afterDuration;
    else target.getCell(rowNumber, 17).value = afterDuration;
  }

  for (const column of [2, 9, 13]) {
    const cell = target.getCell(rowNumber, column);
    cell.alignment = { ...cell.alignment, wrapText: true, vertical: 'top' };
  }
  target.getRow(rowNumber).height = rowHeight(desc, measures, action.eliminated ? '' : desc, target);
}

function writeNoteRow(target: ExcelJS.Worksheet, rowNumber: number, index: number, note: LcaNote) {
  const measures = String(note.measures ?? '');
  target.getCell(rowNumber, 1).value = index + 1;
  target.getCell(rowNumber, 2).value = '已采纳措施（未匹配动作）';
  target.getCell(rowNumber, 8).value = note.ecrs || '-';
  if (measures) target.getCell(rowNumber, 9).value = measures;
  for (const column of [2, 9]) {
    const cell = target.getCell(rowNumber, column);
    cell.alignment = { ...cell.alignment, wrapText: true, vertical: 'top' };
  }
  target.getRow(rowNumber).height = rowHeight('已采纳措施（未匹配动作）', measures, '', target);
}

export async function buildLcaWorkbook(templatePath: string, model: LcaWorkbookModel): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(templatePath);
  const source = workbook.getWorksheet(SOURCE_SHEET);
  if (!source) throw new Error(`Company LCA workbook is missing the ${SOURCE_SHEET} worksheet`);
  if (workbook.worksheets.length === 0) throw new Error('Company LCA workbook contains no worksheets');
  if (!model.stations.length) throw new Error('LCA export requires at least one station');

  const templateIds = workbook.worksheets.map((sheet) => sheet.id);
  const headerMerges = (source.model.merges ?? []).filter((ref) => endRowOfMerge(ref) <= HEADER_LAST_ROW);

  const usedNames = new Set<string>(workbook.worksheets.map((sheet) => sheet.name.toLowerCase()));
  for (const station of model.stations) {
    const totalRows = station.actions.length + station.notes.length;
    const dataLast = DATA_START_ROW + Math.max(1, totalRows) - 1;
    const target = workbook.addWorksheet(uniqueSheetName(station.sheetName, usedNames));
    copyFrame(source, target, dataLast, headerMerges);
    const beforeCounts = topCounts(station.actions);
    const afterCounts = topCounts(station.actions.filter((action) => !action.eliminated));
    writeHeader(target, station, dataLast, beforeCounts, afterCounts);

    station.actions.forEach((action, index) => {
      const rowNumber = DATA_START_ROW + index;
      copyRowStyle(source.getRow(SAMPLE_DATA_ROW), target.getRow(rowNumber));
      mergeDataRow(target, rowNumber);
      writeActionRow(target, rowNumber, index, action);
    });

    station.notes.forEach((note, index) => {
      const rowNumber = DATA_START_ROW + station.actions.length + index;
      copyRowStyle(source.getRow(SAMPLE_DATA_ROW), target.getRow(rowNumber));
      mergeDataRow(target, rowNumber);
      writeNoteRow(target, rowNumber, station.actions.length + index, note);
    });

    if (totalRows === 0) {
      copyRowStyle(source.getRow(SAMPLE_DATA_ROW), target.getRow(DATA_START_ROW));
      mergeDataRow(target, DATA_START_ROW);
    } else {
      const lastRow = DATA_START_ROW + totalRows - 1;
      const computedHeight = target.getRow(lastRow).height ?? 15.75;
      copyRowStyle(source.getRow(SAMPLE_LAST_ROW), target.getRow(lastRow));
      setAfterDivider(target, lastRow);
      target.getRow(lastRow).height = Math.max(computedHeight, 15.75);
    }

    copyConditionalFormatting(source, target, dataLast);
    addLogo(source, target);
  }

  for (const id of templateIds) workbook.removeWorksheet(id);
  workbook.calcProperties.fullCalcOnLoad = true;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
