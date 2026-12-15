import { round1, round2 } from '../../core/shared/util';

export interface LineScenarioSide {
  ct: number;
  va: number;
  rnva: number;
  nva: number;
}

export interface LineScenarioRow {
  station_id: string;
  station_code: string;
  station_name: string;
  seq_no: number;
  baseline_version: number;
  baseline_origin: 'task' | 'original';
  after_version: number;
  status: 'retested' | 'reused';
  before: LineScenarioSide;
  after: LineScenarioSide;
  quality: {
    before: { sample_count: number | null; outlier_count: number };
    after: { sample_count: number | null; outlier_count: number };
  };
  delta_ct: number;
  element_comparison: {
    pairing_rate: number;
    pairs: unknown[];
    added: unknown[];
    removed: unknown[];
    warnings: string[];
  } | null;
}

export interface LineScenarioSummary {
  total_ct_s: number;
  bottleneck_ct_s: number;
  bottlenecks: { station_id: string; station_code: string; station_name: string; ct_s: number }[];
  balance_rate: number;
  va_s: number;
  rnva_s: number;
  nva_s: number;
  va_pct: number;
  rnva_pct: number;
  nva_pct: number;
}

export interface TaskLineBenefit {
  saved_s_per_unit: number;
  annual_volume: number;
  volume_year: number;
  annual_saved_hours: number;
  rate_yuan_per_hour: number | null;
  annual_yuan: number | null;
  formula: string;
}

export function estimateTaskLineBenefit(
  savedSecondsPerUnit: number,
  annualVolume: number,
  hourlyRate: number | null,
  volumeYear: number,
): TaskLineBenefit {
  if (!Number.isFinite(savedSecondsPerUnit)
    || !Number.isFinite(annualVolume) || annualVolume < 0
    || (hourlyRate !== null && (!Number.isFinite(hourlyRate) || hourlyRate <= 0))
    || !Number.isInteger(volumeYear)) {
    throw new RangeError('任务级收益参数无效');
  }
  return {
    saved_s_per_unit: round2(savedSecondsPerUnit),
    annual_volume: annualVolume,
    volume_year: volumeYear,
    annual_saved_hours: round2((savedSecondsPerUnit * annualVolume) / 3600),
    rate_yuan_per_hour: hourlyRate,
    annual_yuan: hourlyRate === null
      ? null
      : round2((savedSecondsPerUnit / 3600) * hourlyRate * annualVolume),
    formula: '年节省工时 = 瓶颈 CT 节省秒数 × CBCO 年度 Volume ÷ 3600；年化收益 = 年节省工时 × 工厂小时费率',
  };
}

function summarize(rows: LineScenarioRow[], side: 'before' | 'after'): LineScenarioSummary {
  const total = round2(rows.reduce((sum, row) => sum + row[side].ct, 0));
  const bottleneckCt = Math.max(0, ...rows.map((row) => row[side].ct));
  const va = round2(rows.reduce((sum, row) => sum + row[side].va, 0));
  const rnva = round2(rows.reduce((sum, row) => sum + row[side].rnva, 0));
  const nva = round2(rows.reduce((sum, row) => sum + row[side].nva, 0));
  const pct = (value: number) => total > 0 ? round1((value / total) * 100) : 0;

  return {
    total_ct_s: total,
    bottleneck_ct_s: round2(bottleneckCt),
    bottlenecks: rows
      .filter((row) => Math.abs(row[side].ct - bottleneckCt) < 1e-6)
      .map((row) => ({
        station_id: row.station_id,
        station_code: row.station_code,
        station_name: row.station_name,
        ct_s: row[side].ct,
      })),
    balance_rate: rows.length > 0 && bottleneckCt > 0
      ? round1((total / (rows.length * bottleneckCt)) * 100)
      : 0,
    va_s: va,
    rnva_s: rnva,
    nva_s: nva,
    va_pct: pct(va),
    rnva_pct: pct(rnva),
    nva_pct: pct(nva),
  };
}

export function summarizeLineScenario(rows: LineScenarioRow[]) {
  const before = summarize(rows, 'before');
  const after = summarize(rows, 'after');
  const retested = rows.filter((row) => row.status === 'retested').length;
  return {
    before,
    after,
    delta: {
      work_content_s: round2(before.total_ct_s - after.total_ct_s),
      bottleneck_ct_s: round2(before.bottleneck_ct_s - after.bottleneck_ct_s),
      balance_rate_pp: round1(after.balance_rate - before.balance_rate),
      va_s: round2(after.va_s - before.va_s),
      rnva_s: round2(after.rnva_s - before.rnva_s),
      nva_s: round2(after.nva_s - before.nva_s),
    },
    coverage: {
      station_count: rows.length,
      retested_count: retested,
      reused_count: rows.length - retested,
      retested_pct: rows.length > 0 ? round1((retested / rows.length) * 100) : 0,
    },
  };
}
