import type { LineRow } from '../api';
import { VA_COLOR } from '../constants';

/** 山积图：工时构成、汇总负荷、警戒线与 ATT 快照。 */
export default function YamazumiChart({
  rows,
  referenceValue,
  referenceLabel,
  referenceColor = '#386b8f',
  referenceDashArray = '2 4',
  balanceBenchmarkCt,
  warningValue,
  warningLabel,
  peakLabel,
  secondaryMetric = 'load',
  ariaLabel = '山积图',
}: {
  rows: LineRow[];
  referenceValue: number | null;
  referenceLabel: string;
  referenceColor?: string;
  referenceDashArray?: string;
  balanceBenchmarkCt: number | null;
  warningValue?: number | null;
  warningLabel: string;
  peakLabel: string;
  secondaryMetric?: 'load' | 'va';
  ariaLabel?: string;
}) {
  const W = 860;
  const H = 300;
  const pad = { l: 46, r: 16, t: 14, b: 46 };
  const maxRowCt = Math.max(0, ...rows.map((row) => row.ct_s));
  const warningCt = warningValue === undefined ? maxRowCt : Math.max(0, warningValue ?? 0);
  const max = Math.max(maxRowCt, warningCt, referenceValue ?? 0, balanceBenchmarkCt ?? 0, 1) * 1.2;
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;
  const slot = innerW / Math.max(rows.length, 1);
  const bw = Math.min(64, slot - 16);
  const y = (v: number) => pad.t + innerH - (v / max) * innerH;
  const warningY = warningCt > 0 ? y(warningCt) : null;
  const referenceY = referenceValue !== null && referenceValue > 0 ? y(referenceValue) : null;
  const labelsOverlap = warningY !== null && referenceY !== null && Math.abs(warningY - referenceY) < 14;

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}>
      <title>{ariaLabel}</title>
      {[0.25, 0.5, 0.75, 1].map((k) => (
        <g key={k}>
          <line x1={pad.l} x2={W - pad.r} y1={y(max * k)} y2={y(max * k)} stroke="#eef1f6" strokeWidth="1" />
          <text x={pad.l - 6} y={y(max * k) + 3} textAnchor="end" fontSize="9" fill="#9aa5b5">
            {(max * k).toFixed(1)}
          </text>
        </g>
      ))}
      {warningY !== null && (
        <>
          <line x1={pad.l} x2={W - pad.r} y1={warningY} y2={warningY} stroke="#b3372f" strokeWidth="1.5" strokeDasharray="6 4" />
          <text x={W - pad.r} y={warningY - 5} textAnchor="end" fontSize="10" fill="#b3372f">
            {warningLabel} {warningCt.toFixed(2)}s
          </text>
        </>
      )}
      {referenceY !== null && (
        <>
          <line
            x1={pad.l}
            x2={W - pad.r}
            y1={referenceY}
            y2={referenceY}
            stroke={referenceColor}
            strokeWidth="1.3"
            strokeDasharray={referenceDashArray}
          />
          <text
            x={W - pad.r}
            y={referenceY + (labelsOverlap ? 12 : -5)}
            textAnchor="end"
            fontSize="10"
            fill={referenceColor}
          >
            {referenceLabel} {referenceValue!.toFixed(2)}s
          </text>
        </>
      )}

      {rows.map((row, index) => {
        const x = pad.l + slot * index + (slot - bw) / 2;
        const segs = [
          { key: 'VA', value: row.va_s },
          { key: 'RNVA', value: row.rnva_s },
          { key: 'NVA', value: row.nva_s },
        ];
        let cursor = 0;
        return (
          <g key={row.station_id}>
            {segs.map((seg) => {
              const h = (seg.value / max) * innerH;
              const top = pad.t + innerH - ((cursor + seg.value) / max) * innerH;
              cursor += seg.value;
              return h > 0.5 ? (
                <rect key={seg.key} x={x} y={top} width={bw} height={h} fill={VA_COLOR[seg.key]} opacity={0.85} />
              ) : null;
            })}
            <text
              x={x + bw / 2}
              y={Math.max(pad.t + 9, y(row.ct_s) - 6)}
              textAnchor="middle"
              fontSize="9"
              fill={row.is_bottleneck ? '#b3372f' : '#3d4a5c'}
              fontWeight={row.is_bottleneck ? '700' : '500'}
            >
              {row.is_bottleneck ? `${peakLabel} ` : ''}{row.ct_s.toFixed(2)}s
            </text>
            <text x={x + bw / 2} y={H - pad.b + 14} textAnchor="middle" fontSize="10" fill="#3d4a5c">
              {row.station_code ?? row.station_id}
            </text>
            <text x={x + bw / 2} y={H - pad.b + 27} textAnchor="middle" fontSize="9" fill="#6b7787">
              {secondaryMetric === 'va'
                ? `${row.ct_s}s / ${row.va_pct}%`
                : balanceBenchmarkCt !== null && balanceBenchmarkCt > 0
                  ? `${((row.ct_s / balanceBenchmarkCt) * 100).toFixed(1)}% 负荷`
                  : '—'}
            </text>
            {row.outlier_count > 0 && (
              <text x={x + bw / 2} y={H - pad.b + 39} textAnchor="middle" fontSize="9" fill="#9a6a00">
                异常{row.outlier_count}
              </text>
            )}
          </g>
        );
      })}
      <line x1={pad.l} x2={W - pad.r} y1={pad.t + innerH} y2={pad.t + innerH} stroke="#cbd5e3" />
      <line x1={pad.l} x2={pad.l} y1={pad.t} y2={pad.t + innerH} stroke="#cbd5e3" />
      <text x={pad.l - 30} y={pad.t + 8} fontSize="9" fill="#9aa5b5">s</text>
    </svg>
  );
}
