import ExcelJS from 'exceljs';
import JSZip = require('jszip');
import { readFile } from 'node:fs/promises';
import { stripVaMarker } from '../../core/shared/util';
import type { TaskStationOperationMode } from '../../entities/task-station.entity';
import type { TimeBucket } from './time-buckets';
import { addMachineDetailsWorksheet, type MachineDetailRow } from './machine-details';

const OVERVIEW_SHEET = 'Overview BOL';
const WCT_SHEET = 'Assembly WCT';
const SOS_SHEET = 'Assembly SOS';
const WCT_FIRST_ROW = 8;
const WCT_LAST_ROW = 999;
const WCT_ROW_STRIDE = 2;
const SOS_FIRST_ROW = 5;
const SOS_FIRST_OPERATOR_COL = 6;
const SOS_TEMPLATE_OPERATOR_COUNT = 35;
const SOS_TEMPLATE_LAST_OPERATOR_COL = SOS_FIRST_OPERATOR_COL + SOS_TEMPLATE_OPERATOR_COUNT - 1;
const SOS_TOTAL_ROW = 40;
const SOS_LAST_TEMPLATE_STATION_ROW = SOS_TOTAL_ROW - 1;

export interface BolAction {
  description: string;
  timeBucket: TimeBucket;
  standardTime: number;
  machineTime?: number;
  sequence?: number;
}

export interface BolStation {
  code: string;
  name: string;
  actions: BolAction[];
  operationMode?: TaskStationOperationMode;
  machineCt?: number | null;
}

export interface BolWorkbookModel {
  programName: string;
  programType: string;
  customer: string;
  programId: string;
  status: string;
  customerLocation: string;
  stations: BolStation[];
  machineDetails?: MachineDetailRow[];
}

function isFormula(value: ExcelJS.CellValue): boolean {
  return value !== null && typeof value === 'object' && 'formula' in value;
}

function copyRowStyle(source: ExcelJS.Row, target: ExcelJS.Row, columnCount: number) {
  target.height = source.height;
  for (let column = 1; column <= columnCount; column += 1) {
    target.getCell(column).style = structuredClone(source.getCell(column).style);
  }
}

function writeOverview(sheet: ExcelJS.Worksheet, model: BolWorkbookModel) {
  sheet.getCell('J4').value = model.programName || null;
  sheet.getCell('J5').value = model.programType || null;
  sheet.getCell('J6').value = model.customer || null;
  sheet.getCell('AF4').value = model.programId || null;
  sheet.getCell('AF5').value = model.status || null;
  sheet.getCell('AF6').value = model.customerLocation || null;
}

function writeWct(sheet: ExcelJS.Worksheet, stations: BolStation[]) {
  for (let rowNumber = WCT_FIRST_ROW; rowNumber <= WCT_LAST_ROW; rowNumber += 1) {
    for (let column = 1; column <= 8; column += 1) {
      const cell = sheet.getCell(rowNumber, column);
      if (!isFormula(cell.value)) cell.value = null;
    }
  }

  const populatedStations = stations.filter((station) => station.actions.length > 0);
  let rowNumber = WCT_FIRST_ROW;
  for (let index = 0; index < populatedStations.length; index += 1) {
    const station = populatedStations[index];
    for (const action of station.actions) {
      if (rowNumber > WCT_LAST_ROW - 1) {
        throw new Error(`BOL 模板最多支持 ${Math.floor((WCT_LAST_ROW - WCT_FIRST_ROW + 1) / WCT_ROW_STRIDE)} 个动作要素`);
      }
      sheet.getCell(rowNumber, 1).value = index + 1;
      sheet.getCell(rowNumber, 2).value = station.code;
      sheet.getCell(rowNumber, 3).value = station.name;
      sheet.getCell(rowNumber, 4).value = stripVaMarker(action.description) || null;
      const timeColumn = {
        manual: 5,
        machine: 6,
        walk: 7,
        wait: 8,
      }[action.timeBucket];
      sheet.getCell(rowNumber, timeColumn).value = action.standardTime;
      const machineTime = Number(action.machineTime);
      if (action.timeBucket !== 'machine' && Number.isFinite(machineTime) && machineTime > 0) {
        sheet.getCell(rowNumber, 6).value = machineTime;
      }
      rowNumber += WCT_ROW_STRIDE;
    }
    if (index < populatedStations.length - 1) rowNumber += WCT_ROW_STRIDE;
  }
}

function writeSosRowFormulas(sheet: ExcelJS.Worksheet, rowNumber: number) {
  sheet.getCell(rowNumber, 3).value = {
    formula: `IF(B${rowNumber}="","",VLOOKUP(B${rowNumber},'Assembly WCT'!B:C,2,0))`,
  };
  sheet.getCell(rowNumber, 4).value = {
    formula: `IF($B${rowNumber}="","",SUMIF('Assembly WCT'!$B$8:$B$999,$B${rowNumber},'Assembly WCT'!$E$8:$E$999)+SUMIF('Assembly WCT'!$B$8:$B$999,$B${rowNumber},'Assembly WCT'!$G$8:$G$999)+SUMIF('Assembly WCT'!$B$8:$B$999,$B${rowNumber},'Assembly WCT'!$H$8:$H$999))`,
  };
  sheet.getCell(rowNumber, 5).value = {
    formula: `IF($B${rowNumber}="","",SUMIF('Assembly WCT'!$B$8:$B$999,$B${rowNumber},'Assembly WCT'!$E$8:$E$999)+SUMIF('Assembly WCT'!$B$8:$B$999,$B${rowNumber},'Assembly WCT'!$G$8:$G$999))`,
  };
}

function writeSos(sheet: ExcelJS.Worksheet, stations: BolStation[]) {
  const populatedStations = stations.filter((station) => station.actions.length > 0);
  const operatorStations = populatedStations.filter((station) => station.operationMode !== 'machine_only');
  const codes = [...new Set(populatedStations.map((station) => station.code).filter(Boolean))];
  const extraStationRows = Math.max(0, codes.length - SOS_TEMPLATE_OPERATOR_COUNT);
  const lastStationRow = SOS_FIRST_ROW + codes.length - 1;
  const stationRangeLastRow = Math.max(SOS_LAST_TEMPLATE_STATION_ROW, lastStationRow);
  const totalRow = SOS_TOTAL_ROW + extraStationRows;

  if (extraStationRows) {
    sheet.unMergeCells(`B${SOS_TOTAL_ROW}:C${SOS_TOTAL_ROW}`);
    sheet.unMergeCells(`B${SOS_TOTAL_ROW + 1}:E${SOS_TOTAL_ROW + 1}`);
    sheet.unMergeCells(`B${SOS_TOTAL_ROW + 2}:E${SOS_TOTAL_ROW + 2}`);
    sheet.spliceRows(SOS_TOTAL_ROW, 0, ...Array.from({ length: extraStationRows }, () => []));
    for (let rowNumber = SOS_TOTAL_ROW; rowNumber <= lastStationRow; rowNumber += 1) {
      copyRowStyle(sheet.getRow(SOS_LAST_TEMPLATE_STATION_ROW), sheet.getRow(rowNumber), sheet.columnCount);
      writeSosRowFormulas(sheet, rowNumber);
    }

    sheet.mergeCells(`B${totalRow}:C${totalRow}`);
    sheet.mergeCells(`B${totalRow + 1}:E${totalRow + 1}`);
    sheet.mergeCells(`B${totalRow + 2}:E${totalRow + 2}`);
    sheet.getCell(totalRow, 4).value = { formula: `SUM(D${SOS_FIRST_ROW}:D${lastStationRow})` };
    sheet.getCell(totalRow, 5).value = { formula: `SUM(E${SOS_FIRST_ROW}:E${lastStationRow})` };
  }

  const lastOperatorColumn = Math.max(
    SOS_TEMPLATE_LAST_OPERATOR_COL,
    SOS_FIRST_OPERATOR_COL + operatorStations.length - 1,
  );
  if (lastOperatorColumn > SOS_TEMPLATE_LAST_OPERATOR_COL) {
    sheet.unMergeCells(`F3:${sheet.getColumn(SOS_TEMPLATE_LAST_OPERATOR_COL).letter}3`);
    const sourceColumn = sheet.getColumn(SOS_TEMPLATE_LAST_OPERATOR_COL);
    for (let column = SOS_TEMPLATE_LAST_OPERATOR_COL + 1; column <= lastOperatorColumn; column += 1) {
      const targetColumn = sheet.getColumn(column);
      if (typeof sourceColumn.width === 'number') targetColumn.width = sourceColumn.width;
      for (let rowNumber = 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
        sheet.getCell(rowNumber, column).style = structuredClone(
          sheet.getCell(rowNumber, SOS_TEMPLATE_LAST_OPERATOR_COL).style,
        );
      }
      sheet.getCell(4, column).value = column - SOS_FIRST_OPERATOR_COL + 1;
    }
    sheet.mergeCells(`F3:${sheet.getColumn(lastOperatorColumn).letter}3`);
  }

  if (extraStationRows || lastOperatorColumn > SOS_TEMPLATE_LAST_OPERATOR_COL) {
    const lastOperatorLetter = sheet.getColumn(lastOperatorColumn).letter;
    for (let column = SOS_FIRST_OPERATOR_COL; column <= lastOperatorColumn; column += 1) {
      const operatorLetter = sheet.getColumn(column).letter;
      const workTime = `SUMIF('Assembly WCT'!$A$8:$A$999,${operatorLetter}$4,'Assembly WCT'!$E$8:$E$999)+SUMIF('Assembly WCT'!$A$8:$A$999,${operatorLetter}$4,'Assembly WCT'!$G$8:$G$999)`;
      sheet.getCell(totalRow, column).value = {
        formula: `IF(IF(${operatorLetter}$4="","",${workTime})=0,"",IF(${operatorLetter}$4="","",${workTime}))`,
      };
      sheet.getCell(totalRow + 1, column).value = {
        formula: `IF(${operatorLetter}${totalRow}="","",MAX($F${totalRow}:$${lastOperatorLetter}${totalRow},$D${SOS_FIRST_ROW}:$E${lastStationRow}))`,
      };
      sheet.getCell(totalRow + 2, column).value = {
        formula: `IF(${operatorLetter}${totalRow + 1}="","",${operatorLetter}${totalRow + 1}-${operatorLetter}${totalRow})`,
      };
    }
  }

  for (let rowNumber = SOS_FIRST_ROW; rowNumber <= stationRangeLastRow; rowNumber += 1) {
    const codeCell = sheet.getCell(rowNumber, 2);
    if (!isFormula(codeCell.value)) codeCell.value = null;
    for (let column = SOS_FIRST_OPERATOR_COL; column <= lastOperatorColumn; column += 1) {
      const operatorCell = sheet.getCell(rowNumber, column);
      if (!isFormula(operatorCell.value)) operatorCell.value = null;
    }
  }

  codes.forEach((code, index) => {
    sheet.getCell(SOS_FIRST_ROW + index, 2).value = code;
  });
  const rowByCode = new Map(codes.map((code, index) => [code, SOS_FIRST_ROW + index]));
  populatedStations.forEach((station) => {
    const rowNumber = rowByCode.get(station.code);
    if (rowNumber === undefined) return;
    if (station.operationMode === 'machine_only') {
      const machineCt = Number(station.machineCt);
      sheet.getCell(rowNumber, 4).value = Number.isFinite(machineCt) && machineCt > 0 ? machineCt : null;
    }
  });
  operatorStations.forEach((station, index) => {
    const rowNumber = rowByCode.get(station.code);
    if (rowNumber !== undefined) sheet.getCell(rowNumber, SOS_FIRST_OPERATOR_COL + index).value = 'O';
  });

  sheet.addConditionalFormatting({
    ref: `F${SOS_FIRST_ROW}:${sheet.getColumn(lastOperatorColumn).letter}${stationRangeLastRow}`,
    rules: [{
      type: 'cellIs',
      operator: 'equal',
      formulae: ['"O"'],
      priority: 100,
      style: {
        fill: {
          type: 'pattern',
          pattern: 'solid',
          bgColor: { argb: 'FFBDD7EE' },
        },
      },
    }],
  });
}

async function restoreTemplateChartParts(templatePath: string, workbookBuffer: Buffer): Promise<Buffer> {
  const [templateArchive, workbookArchive] = await Promise.all([
    JSZip.loadAsync(await readFile(templatePath)),
    JSZip.loadAsync(workbookBuffer),
  ]);
  const chartParts = Object.keys(templateArchive.files)
    .filter((name) => /^xl\/(?:charts|drawings|media)\//.test(name));
  await Promise.all(chartParts.map(async (name) => {
    const sourcePart = templateArchive.file(name);
    if (sourcePart && !sourcePart.dir) {
      workbookArchive.file(name, await sourcePart.async('nodebuffer'));
    }
  }));
  const contentTypes = templateArchive.file('[Content_Types].xml');
  const generatedContentTypes = workbookArchive.file('[Content_Types].xml');
  if (contentTypes && generatedContentTypes) {
    let mergedTypes = await contentTypes.async('string');
    const generatedTypes = await generatedContentTypes.async('string');
    const worksheetOverrides = generatedTypes.match(/<Override\b[^>]*PartName="\/xl\/worksheets\/sheet\d+\.xml"[^>]*\/>/g) ?? [];
    for (const override of worksheetOverrides) {
      const partName = /PartName="([^"]+)"/.exec(override)?.[1];
      if (partName && !mergedTypes.includes(`PartName="${partName}"`)) {
        mergedTypes = mergedTypes.replace('</Types>', `${override}</Types>`);
      }
    }
    workbookArchive.file('[Content_Types].xml', mergedTypes);
  }
  return Buffer.from(await workbookArchive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

export async function buildBolWorkbook(templatePath: string, model: BolWorkbookModel): Promise<Buffer> {
  if (!model.stations.length) throw new Error('BOL export requires at least one station');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(templatePath);

  const overview = workbook.getWorksheet(OVERVIEW_SHEET);
  const wct = workbook.getWorksheet(WCT_SHEET);
  const sos = workbook.getWorksheet(SOS_SHEET);
  if (!overview || !wct || !sos) {
    throw new Error('Company BOL workbook is missing Overview BOL, Assembly WCT, or Assembly SOS');
  }

  writeOverview(overview, model);
  writeWct(wct, model.stations);
  writeSos(sos, model.stations);
  if (model.machineDetails?.length) {
    addMachineDetailsWorksheet(workbook, model.machineDetails);
  }
  workbook.calcProperties.fullCalcOnLoad = true;
  const workbookBuffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return restoreTemplateChartParts(templatePath, workbookBuffer);
}
