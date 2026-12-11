import type {
  LineBalancePlanAnalysis,
  LineBalancePlanItem,
  LineBalancePlanStation,
} from '../api';
import '../styles/line-balance-plan.css';

interface Props {
  analysis: LineBalancePlanAnalysis;
  items?: LineBalancePlanItem[];
  stations?: LineBalancePlanStation[];
  headingLevel?: 2 | 3;
  includeTimeline?: boolean;
}

const seconds = (value: number | undefined) => `${Number(value ?? 0).toFixed(2)} s`;

function categoryClassFor(category: LineBalancePlanItem['time_category']): string {
  switch (category) {
    case 'work': return 'lbp-category-work';
    case 'machine': return 'lbp-category-machine';
    case 'walk': return 'lbp-category-walk';
    case 'wait': return 'lbp-category-wait';
    default: return 'lbp-category-unclassified';
  }
}

function wctTrackMetrics(elapsedSeconds: number) {
  const scale = Math.max(1, Math.ceil(elapsedSeconds));
  const width = Math.max(760, Math.min(3600, scale * 22));
  const step = Math.max(1, Math.ceil(scale / 120));
  const ticks: number[] = [];

  for (let second = 0; second <= scale; second += step) ticks.push(second);
  if (ticks.length > 1 && scale - ticks[ticks.length - 1] < step / 2) ticks.pop();
  if (ticks[ticks.length - 1] !== scale) ticks.push(scale);

  return { scale, width, step, ticks };
}

export function PlanWctTimelineAxis({
  elapsedSeconds,
  emptyLabel = '暂无可用排程',
}: {
  elapsedSeconds: number | null;
  emptyLabel?: string;
}) {
  const hasSchedule = elapsedSeconds !== null && Number.isFinite(elapsedSeconds) && elapsedSeconds > 0;
  if (!hasSchedule) {
    return (
      <div className="lbp-inline-wct-axis is-empty">
        <span>{emptyLabel}</span>
      </div>
    );
  }

  const { scale, width, step, ticks } = wctTrackMetrics(elapsedSeconds);
  return (
    <div
      className="lbp-inline-wct-axis"
      style={{ width: `${width}px`, backgroundSize: `${width / scale * step}px 100%` }}
    >
      {ticks.map((second, index) => (
        <span
          key={second}
          className={index === 0 ? 'is-first' : index === ticks.length - 1 ? 'is-last' : undefined}
          style={{ left: `${second / scale * 100}%` }}
        >
          {second}
        </span>
      ))}
    </div>
  );
}

export function PlanWctTimelineCell({
  elapsedSeconds,
  startSeconds,
  endSeconds,
  category,
  description,
  stationCode,
  opCode,
  parallelSegments = [],
}: {
  elapsedSeconds: number | null;
  startSeconds: number | null;
  endSeconds: number | null;
  category: LineBalancePlanItem['time_category'];
  description: string;
  stationCode: string;
  opCode: string;
  parallelSegments?: {
    startSeconds: number | null;
    endSeconds: number | null;
    category: LineBalancePlanItem['time_category'];
    description: string;
  }[];
}) {
  const segments = [{ startSeconds, endSeconds, category, description }, ...parallelSegments];
  const hasElapsedScale = elapsedSeconds !== null
    && Number.isFinite(elapsedSeconds)
    && elapsedSeconds > 0;
  const scheduledSegments = hasElapsedScale
    ? segments.filter((segment) => segment.startSeconds !== null
      && segment.endSeconds !== null
      && Number.isFinite(segment.startSeconds)
      && Number.isFinite(segment.endSeconds)
      && segment.endSeconds >= segment.startSeconds)
    : [];

  if (!hasElapsedScale || scheduledSegments.length === 0) {
    return (
      <div className="lbp-inline-wct-track is-empty">
        <span className="lbp-wct-visually-hidden">
          {segments.map((segment) => segment.description).join('；')}：暂无可用排程
        </span>
      </div>
    );
  }

  const { scale, width, step } = wctTrackMetrics(elapsedSeconds);
  const labels = scheduledSegments.map((segment) => {
    const start = Math.max(0, segment.startSeconds!);
    const end = Math.max(start, segment.endSeconds!);
    return `${opCode}, ${stationCode}, ${segment.description}, ${segment.category ?? '未分类'}, ${seconds(start)}–${seconds(end)}`;
  });

  return (
    <div
      className="lbp-inline-wct-track"
      style={{ width: `${width}px`, backgroundSize: `${width / scale * step}px 100%` }}
    >
      <span className="lbp-wct-visually-hidden">{labels.join('；')}</span>
      {scheduledSegments.map((segment, index) => {
        const start = Math.max(0, segment.startSeconds!);
        const end = Math.max(start, segment.endSeconds!);
        const left = Math.min(100, start / scale * 100);
        const availableWidth = Math.max(0, 100 - left);
        const barWidth = Math.min(
          availableWidth,
          Math.max(3 / width * 100, (end - start) / scale * 100),
        );
        const label = labels[index];
        return (
          <span
            key={`${segment.category ?? 'unclassified'}-${index}`}
            className={`lbp-inline-wct-bar ${categoryClassFor(segment.category)}`}
            aria-hidden="true"
            title={label}
            style={{
              left: `${left}%`,
              width: `${barWidth}%`,
              ...(scheduledSegments.length > 1
                ? { insetBlockStart: `${3 + index * 10}px`, insetBlockEnd: 'auto', blockSize: '7px' }
                : {}),
            }}
          />
        );
      })}
    </div>
  );
}

function sumStationColumns(row: LineBalancePlanAnalysis['station_rows'][number]) {
  return {
    total: Number(row.category_s.work) + Number(row.category_s.walk) + Number(row.category_s.wait),
    labor: Number(row.category_s.work) + Number(row.category_s.walk),
  };
}

/** BOL「Assembly SOS」形式：工位 × 作业人员的分布矩阵，附人员负荷、瓶颈与平衡损失。 */
export function PlanSosMatrix({
  analysis,
  items = [],
}: Pick<Props, 'analysis' | 'items'>) {
  const stationRows = analysis.station_rows;
  const operatorRows = analysis.operator_rows;
  const bottleneck = Number(analysis.line_bottleneck_s) || 0;
  const takt = analysis.takt_s === null ? null : Number(analysis.takt_s);
  const assignmentByStation = new Map<string, Map<string, number>>();
  for (const item of items) {
    if (!item.station_id || !item.op_code) continue;
    const byOperator = assignmentByStation.get(item.station_id) ?? new Map<string, number>();
    byOperator.set(item.op_code, (byOperator.get(item.op_code) ?? 0) + Math.max(0, Number(item.standard_time_s) || 0));
    assignmentByStation.set(item.station_id, byOperator);
  }

  if (stationRows.length === 0 || operatorRows.length === 0) {
    return (
      <section className="lbp-sos" aria-labelledby="lbp-sos-title">
        <div className="lbp-section-heading">
          <div>
            <h2 id="lbp-sos-title">工位与人员分布（Assembly SOS）</h2>
            <p>按 BOL 汇总表的工位/作业人员矩阵展示分布节拍。</p>
          </div>
        </div>
        <p className="lbp-empty-inline">当前方案缺少工位或 OP 数据，无法生成 SOS 分布矩阵。</p>
      </section>
    );
  }

  return (
    <section className="lbp-sos" aria-labelledby="lbp-sos-title">
      <div className="lbp-section-heading">
        <div>
          <h2 id="lbp-sos-title">工位与人员分布（Assembly SOS）</h2>
          <p>行＝工位，列＝OP；「O」表示该 OP 在此工位有作业分配。</p>
        </div>
        <strong>{stationRows.length} 工位 · {operatorRows.length} OP</strong>
      </div>
      <div className="lbp-sos-wrap" role="region" aria-label="工位与人员分布矩阵，可横向滚动" tabIndex={0}>
        <table className="lbp-sos-table">
          <caption>秒/件 · O = 已分配</caption>
          <thead>
            <tr>
              <th scope="col" className="lbp-sos-seq">#</th>
              <th scope="col">Station</th>
              <th scope="col">Name</th>
              <th scope="col" className="lbp-sos-num">总工时</th>
              <th scope="col" className="lbp-sos-num">作业工时</th>
              {operatorRows.map((operator) => (
                <th scope="col" key={operator.op_code} className="lbp-sos-op">{operator.op_code}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {stationRows.map((station, index) => {
              const assignments = station.station_id
                ? assignmentByStation.get(station.station_id)
                : undefined;
              const columns = sumStationColumns(station);
              return (
                <tr key={station.station_id}>
                  <td className="lbp-sos-seq">{index + 1}</td>
                  <th scope="row" className="lbp-sos-code">{station.station_code}</th>
                  <td className="lbp-sos-name">{station.station_name}</td>
                  <td className="lbp-sos-num">{columns.total.toFixed(2)}</td>
                  <td className="lbp-sos-num">{columns.labor.toFixed(2)}</td>
                  {operatorRows.map((operator) => {
                    const operatorCode = operator.op_code ?? '';
                    const secondsAtStation = operatorCode ? assignments?.get(operatorCode) : undefined;
                    const assigned = secondsAtStation !== undefined;
                    return (
                      <td
                        key={operatorCode || `${station.station_id}-missing-op`}
                        className={`lbp-sos-cell${assigned ? ' is-assigned' : ''}`}
                        title={assigned
                          ? `${operatorCode} · ${station.station_code} · ${seconds(secondsAtStation)}`
                          : undefined}
                      >
                        {assigned ? 'O' : ''}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="lbp-sos-total">
              <th scope="row" colSpan={5}>OP负荷</th>
              {operatorRows.map((operator) => (
                <td key={operator.op_code} className="lbp-sos-num">
                  {Number(operator.workload_s).toFixed(2)}
                </td>
              ))}
            </tr>
            <tr className="lbp-sos-baseline">
              <th scope="row" colSpan={5}>瓶颈</th>
              {operatorRows.map((operator) => (
                <td key={operator.op_code} className="lbp-sos-num">{bottleneck.toFixed(2)}</td>
              ))}
            </tr>
            <tr className="lbp-sos-loss">
              <th scope="row" colSpan={5}>补偿</th>
              {operatorRows.map((operator) => (
                <td key={operator.op_code} className="lbp-sos-num">
                  {(Math.max(0, bottleneck - Number(operator.workload_s) || 0)).toFixed(2)}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row" colSpan={5}>Takt负荷</th>
              {operatorRows.map((operator) => {
                const workload = Number(operator.workload_s) || 0;
                const over = takt !== null && workload > takt;
                return (
                  <td key={operator.op_code} className={`lbp-sos-num${over ? ' is-over-takt' : ''}`}>
                    {takt === null ? '—' : `${(workload / takt * 100).toFixed(1)}%`}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

function chartTime(value: number | undefined): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function balanceChartAxis(analysis: LineBalancePlanAnalysis) {
  const maxValue = Math.max(
    chartTime(analysis.line_bottleneck_s),
    chartTime(analysis.takt_s ?? undefined),
    ...analysis.station_rows.flatMap((row) => [
      chartTime(row.ct_s),
      chartTime(row.category_s.machine),
    ]),
    ...analysis.operator_rows.map((row) => chartTime(row.workload_s)),
    1,
  );
  const rawStep = maxValue / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalizedStep = rawStep / magnitude;
  const stepFactor = [1, 2, 2.5, 5, 10].find((factor) => normalizedStep <= factor) ?? 10;
  const step = stepFactor * magnitude;
  const scale = step * 4;
  return { scale, ticks: Array.from({ length: 5 }, (_, index) => step * index) };
}

function formatAxisTime(value: number): string {
  if (value === 0 || Number.isInteger(value)) return value.toFixed(0);
  return value.toFixed(value < 1 ? 2 : 1);
}

function PlanBalanceColumns({
  rows,
  measure,
  bottleneck,
  takt,
  axisScale,
  axisTicks,
  balanceRate,
  title,
  headingId,
  headingLevel,
  bottleneckLabel,
}: {
  rows: LineBalancePlanAnalysis['operator_rows'] | LineBalancePlanAnalysis['station_rows'];
  measure: 'workload_s' | 'ct_s';
  bottleneck: number;
  takt: number | null;
  axisScale: number;
  axisTicks: number[];
  balanceRate: number;
  title: string;
  headingId: string;
  headingLevel: 2 | 3;
  bottleneckLabel: string;
}) {
  const headingTag = headingLevel === 3 ? 'h3' : 'h2';
  const ChartHeading = headingTag;
  const isStationChart = measure === 'ct_s';
  const operatorCategories = [
    { key: 'work', className: 'lbp-segment-work' },
    { key: 'machine', className: 'lbp-segment-machine' },
    { key: 'walk', className: 'lbp-segment-walk' },
    { key: 'wait', className: 'lbp-segment-wait' },
  ] as const;
  const plotLeft = 52;
  const plotTop = 22;
  const plotHeight = 228;
  const plotBottom = plotTop + plotHeight;
  const rightLabelWidth = 112;
  const plotWidth = Math.max(620, rows.length * 82);
  const chartWidth = plotLeft + plotWidth + rightLabelWidth;
  const chartHeight = plotBottom + 68;
  const groupWidth = rows.length > 0 ? plotWidth / rows.length : plotWidth;
  const xForRow = (index: number) => plotLeft + groupWidth * (index + 0.5);
  const yForTime = (value: number) => plotBottom - value / axisScale * plotHeight;
  const formatSeconds = (value: number) => `${value.toFixed(2)} s`;
  const lineBalanceRate = Number.isFinite(Number(balanceRate)) ? Number(balanceRate) : 0;
  const taktLoad = takt !== null && takt > 0 ? bottleneck / takt * 100 : null;
  const patternId = `${headingId}-compensation-pattern`;
  const svgDescriptionId = `${headingId}-svg-description`;
  const bottleneckLineY = yForTime(bottleneck);
  const taktLineY = takt === null ? null : yForTime(takt);

  return (
    <section className="lbp-chart-panel" aria-labelledby={headingId}>
      <div className="lbp-chart-heading">
        <ChartHeading id={headingId}>{title}</ChartHeading>
        <div className="lbp-chart-kpis">
          <div><span>线平衡率</span><strong>{lineBalanceRate.toFixed(1)}%</strong></div>
          <div>
            <span>{isStationChart ? '瓶颈工位' : '瓶颈 OP'}</span>
            <strong>{bottleneckLabel} · {seconds(bottleneck)}</strong>
          </div>
          <div><span>Takt</span><strong>{takt === null ? '—' : seconds(takt)}</strong></div>
          <div>
            <span>瓶颈 / Takt</span>
            <strong className={taktLoad !== null && taktLoad > 100 ? 'is-over-takt' : undefined}>
              {taktLoad === null ? '—' : `${taktLoad.toFixed(1)}%`}
            </strong>
          </div>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="lbp-empty-inline">暂无数据</p>
      ) : (
        <>
          <figure className="lbp-balance-figure" aria-labelledby={headingId}>
            <div className="lbp-balance-scroll" role="region" aria-label={`${title}柱形图`} tabIndex={0}>
              <svg
                className="lbp-balance-svg"
                viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                style={{ minWidth: `${chartWidth}px` }}
                role="img"
                aria-label={`${title}，秒/件`}
                aria-describedby={svgDescriptionId}
              >
                <desc id={svgDescriptionId}>
                  纵轴为秒/件；{isStationChart
                    ? '蓝柱为工位 CT，青柱为独立 Machine 时间。'
                    : '柱形按 Work、Machine、Walk、Wait 分类堆叠。'}
                  红色斜纹表示到瓶颈的平衡损失；参考线标示瓶颈与 Takt。下方表格提供精确分类数据。
                </desc>
                <defs>
                  <pattern
                    id={patternId}
                    width="7"
                    height="7"
                    patternUnits="userSpaceOnUse"
                    patternTransform="rotate(45)"
                  >
                    <rect width="7" height="7" fill="var(--red)" />
                    <line x1="0" y1="0" x2="0" y2="7" stroke="var(--card)" strokeWidth="2" opacity="0.85" />
                  </pattern>
                </defs>
                {rows.map((row, index) => row.is_bottleneck && (
                  <rect
                    key={`bottleneck-band-${row.op_code ?? row.station_id ?? index}`}
                    className="lbp-chart-bottleneck-band"
                    x={plotLeft + index * groupWidth}
                    y={plotTop}
                    width={groupWidth}
                    height={plotHeight}
                  />
                ))}
                {axisTicks.map((tick) => {
                  const y = yForTime(tick);
                  return (
                    <g key={`tick-${tick}`}>
                      <line className="lbp-chart-grid-line" x1={plotLeft} x2={plotLeft + plotWidth} y1={y} y2={y} />
                      <text className="lbp-chart-axis-label" x={plotLeft - 8} y={y + 3} textAnchor="end">
                        {formatAxisTime(tick)}
                      </text>
                    </g>
                  );
                })}
                <line className="lbp-chart-axis-line" x1={plotLeft} x2={plotLeft} y1={plotTop} y2={plotBottom} />
                <line className="lbp-chart-axis-line" x1={plotLeft} x2={plotLeft + plotWidth} y1={plotBottom} y2={plotBottom} />
                <text className="lbp-chart-unit-label" x="8" y="13">秒/件</text>
                {bottleneck > 0 && (
                  <text className="lbp-chart-reference-label lbp-reference-label-bottleneck" x={plotLeft + plotWidth + 8} y={bottleneckLineY - 4}>
                    瓶颈 {formatSeconds(bottleneck)}
                  </text>
                )}
                {takt !== null && taktLineY !== null && (
                  <text
                    className="lbp-chart-reference-label lbp-reference-label-takt"
                    x={plotLeft + plotWidth + 8}
                    y={taktLineY + (Math.abs(taktLineY - bottleneckLineY) < 14 ? 14 : -4)}
                  >
                    Takt {formatSeconds(takt)}
                  </text>
                )}
                {rows.map((row, index) => {
                  const label = row.op_code ?? row.station_code ?? '—';
                  const value = chartTime(row[measure]);
                  const compensation = Math.max(0, bottleneck - value);
                  const machine = chartTime(row.category_s.machine);
                  const center = xForRow(index);
                  const mainWidth = isStationChart ? 28 : 36;
                  const machineWidth = 16;
                  const machineGap = 5;
                  const mainX = center - (isStationChart ? (mainWidth + machineGap + machineWidth) / 2 : mainWidth / 2);
                  const valueHeight = Math.min(plotHeight, value / axisScale * plotHeight);
                  const valueY = plotBottom - valueHeight;
                  const compensationHeight = Math.max(0, compensation / axisScale * plotHeight);
                  const machineHeight = Math.min(plotHeight, machine / axisScale * plotHeight);
                  const rawSegments = operatorCategories
                    .map((category) => ({
                      ...category,
                      value: chartTime(row.category_s[category.key]),
                    }))
                    .filter((segment) => segment.value > 0);
                  const rawSegmentTotal = rawSegments.reduce((total, segment) => total + segment.value, 0);
                  const segments = !isStationChart && rawSegmentTotal > 0
                    ? rawSegments.map((segment) => ({ ...segment, value: segment.value * value / rawSegmentTotal }))
                    : !isStationChart && value > 0
                      ? [{ key: 'work' as const, label: 'Work', className: 'lbp-segment-work', value }]
                      : [];
                  let segmentBottom = plotBottom;
                  return (
                    <g key={row.op_code ?? row.station_id ?? row.station_code ?? index}>
                      {segments.map((segment) => {
                        const segmentHeight = segment.value / axisScale * plotHeight;
                        const y = segmentBottom - segmentHeight;
                        segmentBottom = y;
                        return (
                          <rect
                            key={segment.key}
                            className={`lbp-chart-bar ${segment.className}`}
                            data-category={segment.key}
                            data-value={segment.value.toFixed(2)}
                            x={mainX}
                            y={y}
                            width={mainWidth}
                            height={segmentHeight}
                          />
                        );
                      })}
                      {isStationChart && value > 0 && (
                        <rect
                          className="lbp-chart-bar lbp-bar-station-ct"
                          data-value={value.toFixed(2)}
                          x={mainX}
                          y={valueY}
                          width={mainWidth}
                          height={valueHeight}
                        />
                      )}
                      {compensationHeight > 0 && (
                        <rect
                          className="lbp-chart-compensation"
                          data-value={compensation.toFixed(2)}
                          x={mainX}
                          y={valueY - compensationHeight}
                          width={mainWidth}
                          height={compensationHeight}
                          fill={`url(#${patternId})`}
                        />
                      )}
                      {isStationChart && machine > 0 && (
                        <rect
                          className="lbp-chart-bar lbp-bar-machine"
                          data-value={machine.toFixed(2)}
                          x={mainX + mainWidth + machineGap}
                          y={plotBottom - machineHeight}
                          width={machineWidth}
                          height={machineHeight}
                        />
                      )}
                      {row.is_bottleneck && value > 0 && (
                        <rect
                          className="lbp-chart-bottleneck-outline"
                          x={mainX - 2}
                          y={valueY - 2}
                          width={mainWidth + 4}
                          height={valueHeight + 4}
                        />
                      )}
                      {valueHeight > 16 && (
                        <text
                          className="lbp-chart-value-label"
                          x={center}
                          y={valueY + 12}
                          textAnchor="middle"
                        >
                          {formatSeconds(value)}
                        </text>
                      )}
                      {isStationChart && machine > 0 && (
                        <text
                          className="lbp-chart-machine-label"
                          x={mainX + mainWidth + machineGap + machineWidth + 4}
                          y={Math.max(plotTop + 10, plotBottom - machineHeight + 10)}
                          textAnchor="start"
                        >
                          M {machine.toFixed(2)}
                        </text>
                      )}
                      <text className={`lbp-chart-category-label${row.is_bottleneck ? ' is-bottleneck' : ''}`} x={center} y={plotBottom + 17} textAnchor="middle">
                        {label}
                      </text>
                      {isStationChart && row.station_name && (
                        <text className="lbp-chart-station-name" x={center} y={plotBottom + 32} textAnchor="middle">
                          {row.station_name}
                        </text>
                      )}
                      {row.is_bottleneck && (
                        <text className="lbp-chart-bottleneck-tag" x={center} y={plotBottom + 51} textAnchor="middle">
                          瓶颈
                        </text>
                      )}
                    </g>
                  );
                })}
                {bottleneck > 0 && (
                  <line
                    className="lbp-chart-reference lbp-reference-bottleneck"
                    x1={plotLeft}
                    x2={plotLeft + plotWidth}
                    y1={bottleneckLineY}
                    y2={bottleneckLineY}
                  />
                )}
                {taktLineY !== null && (
                  <line
                    className="lbp-chart-reference lbp-reference-takt"
                    x1={plotLeft}
                    x2={plotLeft + plotWidth}
                    y1={taktLineY}
                    y2={taktLineY}
                  />
                )}
              </svg>
            </div>
            <figcaption className="lbp-chart-legend">
              {!isStationChart && (
                <>
                  <span><i className="is-work" aria-hidden="true" />Work</span>
                  <span><i className="is-machine" aria-hidden="true" />Machine</span>
                  <span><i className="is-walk" aria-hidden="true" />Walk</span>
                  <span><i className="is-wait" aria-hidden="true" />Wait</span>
                </>
              )}
              {isStationChart && (
                <>
                  <span><i className="is-work" aria-hidden="true" />工位 CT</span>
                  <span><i className="is-machine" aria-hidden="true" />Machine（独立）</span>
                </>
              )}
              <span><i className="is-compensation" aria-hidden="true" />平衡损失</span>
              <span><i className="is-bottleneck" aria-hidden="true" />瓶颈</span>
              {takt !== null && <span><i className="is-takt" aria-hidden="true" />Takt</span>}
              <span className="lbp-chart-legend-unit">秒/件</span>
            </figcaption>
          </figure>
          <div className="lbp-table-wrap" role="region" aria-label={`${title}工时数据表`} tabIndex={0}>
            <table className="lbp-data-table lbp-balance-table">
              <caption>{isStationChart ? '工位' : 'OP'}工时 · 秒/件</caption>
              <thead>
                <tr>
                  <th scope="col">{isStationChart ? '工位' : 'OP'}</th>
                  <th scope="col">Work</th>
                  <th scope="col">Machine</th>
                  <th scope="col">Walk</th>
                  <th scope="col">Wait</th>
                  <th scope="col">{isStationChart ? 'CT' : '负荷'}</th>
                  <th scope="col">补偿</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.op_code ?? row.station_id ?? row.station_code}>
                    <th scope="row">{row.op_code ?? `${row.station_code ?? ''} ${row.station_name ?? ''}`.trim()}</th>
                    <td>{seconds(row.category_s.work)}</td>
                    <td>{seconds(row.category_s.machine)}</td>
                    <td>{seconds(row.category_s.walk)}</td>
                    <td>{seconds(row.category_s.wait)}</td>
                    <td>{seconds(Number(row[measure]) || 0)}</td>
                    <td className="lbp-compensation-value">
                      {seconds(Math.max(0, bottleneck - (Number(row[measure]) || 0)))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

export function PlanTimeline({ analysis, items, stations }: Required<Pick<Props, 'analysis'>> & Pick<Props, 'items' | 'stations'>) {
  const rows = items ?? [];
  const scale = Math.max(Number(analysis.elapsed_s) || 0, 0.01);
  const itemById = new Map(rows.map((item) => [item.item_id ?? '', item]));
  const stationById = new Map((stations ?? []).map((station) => [station.station_id, station]));

  if (analysis.timeline.length === 0) {
    return <p className="lbp-empty-inline">暂无可用时间轴；请检查作业顺序和并行关系。</p>;
  }

  return (
    <section className="lbp-timeline" aria-labelledby="lbp-timeline-title">
      <div className="lbp-section-heading">
        <div>
          <h2 id="lbp-timeline-title">派生作业时间轴</h2>
          <p>按工位顺序与 OP 顺序建立依赖；并行作业可同时开始，走动时间作为独立作业保留。</p>
        </div>
        <strong>排程跨度 {seconds(analysis.elapsed_s)}</strong>
      </div>
      <div className="lbp-timeline-axis" aria-hidden="true">
        <span>0 s</span><span>{seconds(scale)}</span>
      </div>
      <ol className="lbp-timeline-list">
        {analysis.timeline.map((timed) => {
          const item = itemById.get(timed.item_id);
          const station = item ? stationById.get(item.station_id) : undefined;
          const start = Number(timed.start_s);
          const end = Number(timed.end_s);
          const width = Math.max(0.7, (end - start) / scale * 100);
          const left = Math.min(99.3, start / scale * 100);
          return (
            <li className="lbp-timeline-row" key={timed.item_id}>
              <div className="lbp-timeline-label">
                <strong>{item?.description ?? timed.item_id}</strong>
                <span>{station?.station_code ?? item?.station_id ?? '—'} · {item?.op_code ?? '—'} · {seconds(start)}–{seconds(end)}</span>
              </div>
              <div className="lbp-timeline-track" aria-hidden="true">
                <span className={`lbp-timeline-bar ${categoryClassFor(item?.time_category ?? null)}`}
                  style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }} />
              </div>
            </li>
          );
        })}
      </ol>
      <div className="lbp-table-wrap" role="region" aria-label="派生作业时间明细" tabIndex={0}>
        <table className="lbp-data-table">
          <caption>派生作业时间明细（秒）</caption>
          <thead>
            <tr><th scope="col">作业</th><th scope="col">工位</th><th scope="col">OP</th><th scope="col">开始</th><th scope="col">结束</th></tr>
          </thead>
          <tbody>
            {analysis.timeline.map((timed) => {
              const item = itemById.get(timed.item_id);
              const station = item ? stationById.get(item.station_id) : undefined;
              return (
                <tr key={timed.item_id}>
                  <th scope="row">{item?.description ?? timed.item_id}</th>
                  <td>{station?.station_code ?? item?.station_id ?? '—'}</td>
                  <td>{item?.op_code ?? '—'}</td>
                  <td>{seconds(timed.start_s)}</td>
                  <td>{seconds(timed.end_s)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function LineBalancePlanCharts({
  analysis,
  items,
  stations,
  headingLevel = 2,
  includeTimeline = true,
}: Props) {
  const bottleneck = Number(analysis.line_bottleneck_s) || 0;
  const rawTakt = analysis.takt_s === null ? null : Number(analysis.takt_s);
  const takt = rawTakt !== null && Number.isFinite(rawTakt) && rawTakt > 0 ? rawTakt : null;
  const axis = balanceChartAxis(analysis);
  const bottleneckStation = analysis.station_rows.find((row) => row.is_bottleneck);

  return (
    <div className="lbp-visuals">
      <PlanSosMatrix analysis={analysis} items={items ?? []} />
      <div className="lbp-chart-grid">
        <PlanBalanceColumns
          rows={analysis.operator_rows}
          measure="workload_s"
          bottleneck={bottleneck}
          takt={takt}
          axisScale={axis.scale}
          axisTicks={axis.ticks}
          balanceRate={analysis.operator_balance_rate}
          title="人员平衡图"
          headingId="lbp-operator-chart-title"
          headingLevel={headingLevel}
          bottleneckLabel={analysis.operator_rows.find((row) => row.is_bottleneck)?.op_code ?? '—'}
        />
        <PlanBalanceColumns
          rows={analysis.station_rows}
          measure="ct_s"
          bottleneck={bottleneck}
          takt={takt}
          axisScale={axis.scale}
          axisTicks={axis.ticks}
          balanceRate={analysis.station_balance_rate}
          title="工位平衡图"
          headingId="lbp-station-chart-title"
          headingLevel={headingLevel}
          bottleneckLabel={bottleneckStation?.station_code ?? '—'}
        />
      </div>
      {includeTimeline && <PlanTimeline analysis={analysis} items={items} stations={stations} />}
    </div>
  );
}
