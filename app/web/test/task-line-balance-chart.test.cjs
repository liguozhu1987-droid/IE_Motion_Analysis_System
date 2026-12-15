const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

async function main() {
  const { createServer } = await import('vite');
  const server = await createServer({
    configFile: path.resolve(__dirname, '..', 'vite.config.ts'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  try {
    const { default: YamazumiChart } = await server.ssrLoadModule('/src/components/YamazumiChart.tsx');
    const {
      default: LineBalancePlanCharts,
      PlanSosMatrix,
      PlanWctTimelineAxis,
      PlanWctTimelineCell,
    } = await server.ssrLoadModule('/src/components/LineBalancePlanCharts.tsx');
    const {
      assignPlanItemsToOperator,
      filterPlanAssignmentRows,
      formatPlanTime,
      groupParallelMachineItems,
      groupPlanIssues,
      isOperatorAssignablePlanItem,
      movePlanItemWithinOperator,
      normalizePlanCode,
      planCumulativeCtByItemKey,
      planCodeRowBackgrounds,
      planWctTimeCells,
    } = await server.ssrLoadModule('/src/line-balance-plan-utils.ts');
    const render = (rows, warningLabel, peakLabel) => renderToStaticMarkup(
      React.createElement(YamazumiChart, {
        rows,
        referenceValue: 115,
        referenceLabel: 'ATT',
        balanceBenchmarkCt: 100,
        warningLabel,
        peakLabel,
        ariaLabel: 'line balance chart',
      }),
    );
    const row = (stationId, ct, isBottleneck) => ({
      station_id: stationId,
      station_code: stationId,
      ct_s: ct,
      va_s: ct * 0.5,
      rnva_s: ct * 0.3,
      nva_s: ct * 0.2,
      va_pct: 50,
      is_bottleneck: isBottleneck,
      outlier_count: 0,
    });

    const stationChart = render([
      row('S01', 60, false),
      row('S02', 100, true),
    ], '工位警戒线', '瓶颈');
    assert.match(stationChart, /工位警戒线 100\.00s/);
    assert.match(stationChart, /ATT 115\.00s/);
    assert.match(stationChart, /瓶颈 100\.00s/);
    assert.match(stationChart, /60\.0% 负荷/);

    const operatorChart = render([
      row('S01', 45, false),
      row('S02', 60, true),
    ], '人员警戒线', '人员最大');
    assert.match(operatorChart, /人员警戒线 60\.00s/);
    assert.match(operatorChart, /ATT 115\.00s/);
    assert.match(operatorChart, /人员最大 60\.00s/);
    assert.match(operatorChart, /45\.0% 负荷/);

    const lineAnalysisChart = renderToStaticMarkup(
      React.createElement(YamazumiChart, {
        rows: [row('S01', 60, true)],
        referenceValue: 90,
        referenceLabel: 'TT',
        referenceColor: '#b3372f',
        referenceDashArray: '6 4',
        balanceBenchmarkCt: 60,
        warningValue: null,
        warningLabel: '瓶颈 CT',
        peakLabel: '瓶颈',
        secondaryMetric: 'va',
      }),
    );
    assert.match(lineAnalysisChart, /TT 90\.00s/);
    assert.doesNotMatch(lineAnalysisChart, /瓶颈 CT 60\.00s/);
    assert.match(lineAnalysisChart, /60s \/ 50%/);

    const plannedCharts = renderToStaticMarkup(React.createElement(LineBalancePlanCharts, {
      analysis: {
        station_rows: [{
          station_id: 'station-a', station_code: 'A01', station_name: '预装',
          ct_s: 6, labor_content_s: 6, category_s: { work: 5, machine: 2, walk: 1, wait: 0 }, is_bottleneck: false,
        }, {
          station_id: 'station-b', station_code: 'B02', station_name: '总装',
          ct_s: 10, labor_content_s: 10, category_s: { work: 9, machine: 4, walk: 1, wait: 0 }, is_bottleneck: true,
        }],
        operator_rows: [{
          op_code: 'OP01', label: null, workload_s: 6,
          category_s: { work: 4, machine: 0, walk: 1, wait: 1 }, is_bottleneck: false,
        }, {
          op_code: 'OP02', label: null, workload_s: 10,
          category_s: { work: 10, machine: 0, walk: 0, wait: 0 }, is_bottleneck: true,
        }],
        line_bottleneck_s: 10, takt_s: 12, takt_load_pct: 83.3,
        station_balance_rate: 80, operator_balance_rate: 80,
        timeline: [], elapsed_s: 0, issues: [],
      },
      items: [],
      stations: [],
      headingLevel: 3,
    }));
    assert.ok(plannedCharts.indexOf('人员平衡图') < plannedCharts.indexOf('工位平衡图'));
    assert.match(plannedCharts, /<h3 id="lbp-operator-chart-title">人员平衡图<\/h3>/);
    assert.match(plannedCharts, /<span>线平衡率<\/span><strong>80\.0%<\/strong>/);
    assert.match(plannedCharts, /瓶颈 OP<\/span><strong>OP02 · 10\.00 s/);
    assert.match(plannedCharts, /瓶颈工位<\/span><strong>B02 · 10\.00 s/);
    assert.match(plannedCharts, /class="lbp-balance-svg"[^>]*role="img"[^>]*aria-label="人员平衡图，秒\/件"/);
    assert.match(plannedCharts, /class="lbp-chart-grid-line"/);
    assert.match(plannedCharts, /lbp-reference-bottleneck/);
    assert.match(plannedCharts, /lbp-reference-takt/);
    assert.match(plannedCharts, /Takt 12\.00 s/);
    assert.match(plannedCharts, /data-category="wait" data-value="1\.00"/);
    assert.match(plannedCharts, /class="lbp-chart-compensation" data-value="4\.00"/);
    assert.match(plannedCharts, /class="lbp-chart-bar lbp-bar-station-ct" data-value="6\.00"/);
    assert.match(plannedCharts, /class="lbp-chart-bar lbp-bar-machine" data-value="2\.00"/);
    assert.match(plannedCharts, /class="lbp-chart-machine-label"[^>]*>M 2\.00<\/text>/);
    assert.match(plannedCharts, /Machine（独立）/);
    assert.match(plannedCharts, /<caption>工位工时 · 秒\/件<\/caption>/);
    assert.match(plannedCharts, /<th scope="col">补偿<\/th>/);
    const overTaktChart = renderToStaticMarkup(React.createElement(LineBalancePlanCharts, {
      analysis: {
        station_rows: [{
          station_id: 'station-a', station_code: 'A01', ct_s: 10,
          category_s: { work: 10, machine: 0, walk: 0, wait: 0 }, is_bottleneck: true,
        }],
        operator_rows: [{
          op_code: 'OP01', workload_s: 10,
          category_s: { work: 10, machine: 0, walk: 0, wait: 0 }, is_bottleneck: true,
        }],
        line_bottleneck_s: 10, takt_s: 8, takt_load_pct: 125,
        station_balance_rate: 100, operator_balance_rate: 100,
        timeline: [], elapsed_s: 0, issues: [],
      },
      items: [],
      stations: [],
      includeTimeline: false,
    }));
    assert.match(overTaktChart, /<strong class="is-over-takt">125\.0%<\/strong>/);

    const machineTimeline = renderToStaticMarkup(React.createElement(PlanWctTimelineCell, {
      elapsedSeconds: 10,
      startSeconds: 2,
      endSeconds: 5,
      category: 'machine',
      description: '设备压合',
      stationCode: 'PA10',
      opCode: 'OP03',
    }));
    assert.match(machineTimeline, /lbp-inline-wct-bar lbp-category-machine/);
    assert.match(machineTimeline, /设备压合/);

    const sosMatrix = renderToStaticMarkup(React.createElement(PlanSosMatrix, {
      analysis: {
        station_rows: [{
          station_id: 'station-a', station_code: 'A01', station_name: '预装',
          ct_s: 43, labor_content_s: 43,
          category_s: { work: 40, machine: 12, walk: 3, wait: 5 },
          is_bottleneck: true,
        }],
        operator_rows: [{
          op_code: 'OP01', label: null, workload_s: 43,
          category_s: { work: 40, machine: 0, walk: 3, wait: 0 },
          is_bottleneck: true,
        }],
        line_bottleneck_s: 43, takt_s: 50, takt_load_pct: 86,
        station_balance_rate: 100, operator_balance_rate: 100,
        timeline: [], elapsed_s: 0, issues: [],
      },
      items: [
        { station_id: 'station-a', op_code: 'OP01', time_category: 'work', standard_time_s: 40 },
        { station_id: 'station-a', op_code: 'OP01', time_category: 'machine', standard_time_s: 12 },
      ],
    }));
    assert.match(sosMatrix, /工位与人员分布（Assembly SOS）/);
    assert.match(sosMatrix, /<th scope="row" class="lbp-sos-code">A01<\/th>/);
    assert.match(sosMatrix, /class="lbp-sos-num">48\.00<\/td>/, 'SOS total matches Work + Walk + Wait and excludes Machine');
    assert.match(sosMatrix, /class="lbp-sos-num">43\.00<\/td>/, 'SOS work time matches Work + Walk');
    assert.match(sosMatrix, /class="lbp-sos-cell is-assigned"[^>]*>O<\/td>/);
    const sosHead = sosMatrix.match(/<thead>([\s\S]*?)<\/thead>/)?.[1] ?? '';
    assert.equal((sosHead.match(/<tr/g) ?? []).length, 1, 'SOS uses one compact header row');
    assert.match(sosHead, /<th scope="col" class="lbp-sos-op">OP01<\/th>/);
    assert.match(sosMatrix, /OP负荷/);
    assert.match(sosMatrix, />瓶颈<\/th>/);
    assert.match(sosMatrix, /补偿/);

    const wctAxis = renderToStaticMarkup(React.createElement(PlanWctTimelineAxis, {
      elapsedSeconds: 4,
    }));
    assert.match(wctAxis, /class="lbp-inline-wct-axis"/);
    assert.match(wctAxis, />0<\/span>/);
    assert.match(wctAxis, />4<\/span>/);

    const wctCell = renderToStaticMarkup(React.createElement(PlanWctTimelineCell, {
      elapsedSeconds: 10,
      startSeconds: 2,
      endSeconds: 6,
      category: 'walk',
      description: '搬运组件',
      stationCode: 'S01',
      opCode: 'OP02',
    }));
    assert.match(wctCell, /lbp-inline-wct-bar lbp-category-walk/);
    assert.match(wctCell, /left:20%;width:40%/);
    assert.match(wctCell, /OP02, S01, 搬运组件, walk, 2\.00 s–6\.00 s/);

    const parallelWctCell = renderToStaticMarkup(React.createElement(PlanWctTimelineCell, {
      elapsedSeconds: 30,
      startSeconds: 0,
      endSeconds: 24.81,
      category: 'wait',
      description: '等待设备焊接PDF',
      stationCode: 'PA10',
      opCode: 'OP03',
      parallelSegments: [{
        startSeconds: 0,
        endSeconds: 24.56,
        category: 'machine',
        description: '设备焊接PDF',
      }],
    }));
    assert.equal((parallelWctCell.match(/lbp-inline-wct-bar/g) ?? []).length, 2);
    assert.match(parallelWctCell, /lbp-inline-wct-bar lbp-category-wait/);
    assert.match(parallelWctCell, /lbp-inline-wct-bar lbp-category-machine/);
    assert.match(parallelWctCell, /等待设备焊接PDF, wait, 0\.00 s–24\.81 s；OP03, PA10, 设备焊接PDF, machine, 0\.00 s–24\.56 s/);

    const sourcePair = {
      source_element_id: 'element-pa10-weld',
      source_segment_id: 'segment-pa10',
      station_id: 'station-pa10',
      station_order: 4,
      parallel_group: 'parallel-pa10-weld',
      op_code: 'OP03',
      op_order: 6,
      activity_kind: 'cycle',
      frequency_qty: 1,
      frequency_unit: 'piece',
      wait_mode: 'free_to_leave',
      walk_from_station_id: null,
      walk_to_station_id: null,
      operator_required: 0,
    };
    const personWait = {
      ...sourcePair,
      item_id: 'person-wait',
      client_key: 'person-wait',
      description: '等待设备焊接PDF',
      time_category: 'wait',
      standard_time_s: '24.81',
    };
    const deviceWork = {
      ...sourcePair,
      item_id: 'device-work',
      client_key: 'device-work',
      description: '设备焊接PDF',
      time_category: 'machine',
      standard_time_s: '24.56000',
      wait_mode: null,
    };
    const parallelTimeline = new Map([
      ['person-wait', { start_s: 0, end_s: 24.81 }],
      ['device-work', { start_s: 0, end_s: 24.56 }],
    ]);
    const groupedRows = groupParallelMachineItems([
      { item: personWait, index: 0 },
      { item: deviceWork, index: 1 },
    ], parallelTimeline);
    assert.equal(groupedRows.length, 1);
    assert.equal(groupedRows[0].item.client_key, 'person-wait');
    assert.equal(groupedRows[0].machineItem.client_key, 'device-work');
    assert.deepEqual(planWctTimeCells(personWait, deviceWork), {
      work: null,
      machine: 24.56,
      walk: null,
      wait: 24.81,
      ct: 24.81,
    });
    assert.equal(formatPlanTime('24.56000'), '24.6');
    assert.equal(formatPlanTime('1.02666'), '1.0');
    const codeBackgrounds = planCodeRowBackgrounds(['PA10', 'CCR2', ' pa10 ', null]);
    assert.equal(codeBackgrounds.size, 2, 'case and whitespace variants share one Code color');
    assert.equal(codeBackgrounds.get(normalizePlanCode('PA10')), codeBackgrounds.get(normalizePlanCode(' pa10 ')));
    assert.notEqual(codeBackgrounds.get('PA10'), codeBackgrounds.get('CCR2'), 'different Codes receive distinct backgrounds');
    const fourCodeBackgrounds = planCodeRowBackgrounds(['PA10', 'CCR2', 'A', 'B']);
    assert.deepEqual(
      new Set(fourCodeBackgrounds.values()),
      new Set([
        'var(--card-solid)',
        'color-mix(in srgb, var(--blue) 10%, var(--card-solid))',
      ]),
      'all Codes alternate between only white and light blue',
    );
    const displayOrderBackgrounds = planCodeRowBackgrounds(['PA10', 'CCR2', 'NEXT']);
    assert.deepEqual(
      [...displayOrderBackgrounds.values()],
      [
        'var(--card-solid)',
        'color-mix(in srgb, var(--blue) 10%, var(--card-solid))',
        'var(--card-solid)',
      ],
      'each new Code alternates in first-display order',
    );
    const assignmentFilterRows = [
      { item: { ...personWait, client_key: 'pa10-one', station_id: 'station-a' }, index: 0 },
      { item: { ...personWait, client_key: 'ccr2-one', station_id: 'station-b' }, index: 1 },
      { item: { ...personWait, client_key: 'pa10-two', station_id: 'station-a' }, index: 2 },
    ];
    const stationCodeById = new Map([['station-a', 'PA10'], ['station-b', 'CCR2']]);
    assert.deepEqual(
      filterPlanAssignmentRows(assignmentFilterRows, new Set(['PA10']), new Set(), stationCodeById)
        .map(({ item }) => item.client_key),
      ['pa10-one', 'pa10-two'],
      'Code filter includes all rows for selected Code',
    );
    assert.deepEqual(
      filterPlanAssignmentRows(assignmentFilterRows, new Set(), new Set(['station-b']), stationCodeById)
        .map(({ item }) => item.client_key),
      ['ccr2-one'],
      'Station filter includes all rows for selected station',
    );
    assert.deepEqual(
      filterPlanAssignmentRows(assignmentFilterRows, new Set(['PA10']), new Set(['station-b']), stationCodeById),
      [],
      'Code and Station filters intersect',
    );

    const separatedRows = groupParallelMachineItems([
      { item: personWait, index: 0 },
      { item: deviceWork, index: 1 },
    ], new Map([
      ['person-wait', { start_s: 0, end_s: 24.81 }],
      ['device-work', { start_s: 1, end_s: 25.56 }],
    ]));
    assert.equal(separatedRows.length, 2, 'items in the same source group but different start ranges remain separate');

    const assignmentRows = [
      { client_key: 'keep', op_code: 'OP01', op_order: 1, description: 'keep' },
      { client_key: 'move-a', op_code: 'OP01', op_order: 2, description: 'move a' },
      { client_key: 'move-b', op_code: '', op_order: 1, description: 'move b' },
      { client_key: 'target', op_code: 'OP02', op_order: 4, description: 'target' },
    ];
    const selectedAssignment = assignPlanItemsToOperator(assignmentRows, 'OP02', new Set(['move-a', 'move-b']));
    assert.deepEqual(selectedAssignment.assignedKeys, ['move-a', 'move-b']);
    assert.deepEqual(
      selectedAssignment.items.map(({ client_key, op_code, op_order }) => ({ client_key, op_code, op_order })),
      [
        { client_key: 'keep', op_code: 'OP01', op_order: 1 },
        { client_key: 'move-a', op_code: 'OP02', op_order: 5 },
        { client_key: 'move-b', op_code: 'OP02', op_order: 6 },
        { client_key: 'target', op_code: 'OP02', op_order: 4 },
      ],
    );
    const unassignedAssignment = assignPlanItemsToOperator(assignmentRows, 'OP02', new Set());
    assert.deepEqual(unassignedAssignment.assignedKeys, ['move-b']);
    assert.equal(unassignedAssignment.items.find((item) => item.client_key === 'move-b').op_order, 5);
    const pureMachineAssignment = {
      client_key: 'pure-machine',
      op_code: 'OP02',
      op_order: 2,
      station_operation_mode: 'machine_only',
      time_category: 'machine',
      description: '设备压合',
    };
    assert.equal(isOperatorAssignablePlanItem(pureMachineAssignment), false);
    const blockedMachineAssignment = assignPlanItemsToOperator(
      [pureMachineAssignment],
      'OP01',
      new Set(['pure-machine']),
    );
    assert.deepEqual(blockedMachineAssignment.assignedKeys, []);
    assert.equal(blockedMachineAssignment.items[0].op_code, 'OP02', 'pure equipment rows never enter operator assignment');
    assert.deepEqual(
      movePlanItemWithinOperator([pureMachineAssignment], 'pure-machine', 1),
      [pureMachineAssignment],
      'pure equipment rows cannot be reordered within an OP sequence',
    );
    const reorderedRows = movePlanItemWithinOperator([
      { client_key: 'first', op_code: 'OP01', op_order: 1 },
      { client_key: 'pair-work', op_code: 'OP01', op_order: 2 },
      { client_key: 'pair-machine', op_code: 'OP01', op_order: 2 },
      { client_key: 'last', op_code: 'OP01', op_order: 3 },
      { client_key: 'other-op', op_code: 'OP02', op_order: 1 },
    ], 'pair-work', 1);
    assert.deepEqual(reorderedRows.map(({ client_key, op_code, op_order }) => ({ client_key, op_code, op_order })), [
      { client_key: 'first', op_code: 'OP01', op_order: 1 },
      { client_key: 'pair-work', op_code: 'OP01', op_order: 3 },
      { client_key: 'pair-machine', op_code: 'OP01', op_order: 3 },
      { client_key: 'last', op_code: 'OP01', op_order: 2 },
      { client_key: 'other-op', op_code: 'OP02', op_order: 1 },
    ], 'reordering preserves parallel rows as one block and does not change other OPs');
    assert.deepEqual(
      movePlanItemWithinOperator(reorderedRows, 'first', -1).map(({ op_order }) => op_order),
      reorderedRows.map(({ op_order }) => op_order),
      'cannot move the first operation before the start of its OP sequence',
    );

    const pairedAssignment = assignPlanItemsToOperator(
      [personWait, deviceWork],
      'OP02',
      new Set(['person-wait', 'device-work']),
    );
    assert.deepEqual(pairedAssignment.assignedKeys.sort(), ['device-work', 'person-wait']);
    assert.equal(pairedAssignment.items[0].op_code, 'OP02');
    assert.equal(pairedAssignment.items[1].op_code, 'OP02');
    assert.equal(pairedAssignment.items[0].op_order, pairedAssignment.items[1].op_order);
    const singleAssignment = assignPlanItemsToOperator(
      [personWait, deviceWork],
      'OP02',
      new Set(['person-wait']),
    );
    assert.deepEqual(singleAssignment.assignedKeys, ['person-wait']);
    assert.equal(singleAssignment.items[1].op_code, 'OP03', 'unmerged rows remain independently assignable');

    assert.deepEqual(planWctTimeCells({ time_category: 'machine', standard_time_s: '3.25' }), {
      work: null,
      machine: 3.25,
      walk: null,
      wait: null,
      ct: 3.25,
    });

    const cumulativeCtByItemKey = planCumulativeCtByItemKey([
      { client_key: 'station-a-first', station_code: 'PA10', time_category: 'work', standard_time_s: 20 },
      { client_key: 'station-b-first', station_code: 'PA12', time_category: 'work', standard_time_s: 5 },
      { client_key: 'station-a-second', station_code: 'PA10', time_category: 'walk', standard_time_s: 4 },
      { client_key: 'station-a-machine', station_code: 'PA10', time_category: 'machine', standard_time_s: 99 },
      { client_key: 'station-a-independent-machine', station_code: 'PA10', time_category: 'machine', standard_time_s: 6, source_actor_kind: 'machine' },
      { client_key: 'station-machine-only', station_code: 'PA11', time_category: 'machine', standard_time_s: 12, station_operation_mode: 'machine_only' },
      { client_key: 'station-a-wait', station_code: 'PA10', time_category: 'wait', standard_time_s: 2 },
      { client_key: 'no-code-first', station_code: null, time_category: 'work', standard_time_s: 7 },
      { client_key: 'no-code-second', station_code: null, time_category: 'work', standard_time_s: 3 },
    ]);
    assert.deepEqual([...cumulativeCtByItemKey], [
      ['station-a-first', 20],
      ['station-b-first', 5],
      ['station-a-second', 24],
      ['station-a-machine', 24],
      ['station-a-independent-machine', 24],
      ['station-machine-only', 12],
      ['station-a-wait', 26],
      ['no-code-first', 7],
      ['no-code-second', 3],
    ], 'CT accumulates Work/Walk/Wait except pure machine stations, which count Machine rows only');

    const issueGroups = groupPlanIssues([
      { code: 'invalid-time', item_ids: ['item-a'], message: 'invalid time item-a' },
      { code: 'invalid-time', item_ids: ['item-a', 'item-b'], message: 'invalid time item-b' },
      { code: 'unclassified', item_ids: ['item-b'], message: 'unclassified item-b' },
    ]);
    assert.deepEqual(issueGroups.map(({ code, count }) => ({ code, count })), [
      { code: 'invalid-time', count: 2 },
      { code: 'unclassified', count: 1 },
    ]);

    const planPage = fs.readFileSync(path.resolve(__dirname, '..', 'src/pages/LineBalancePlanPage.tsx'), 'utf8');
    const assignmentColumnFilter = fs.readFileSync(
      path.resolve(__dirname, '..', 'src/components/AssignmentColumnFilter.tsx'),
      'utf8',
    );
    assert.match(planPage, /role="tablist" aria-label="产线平衡规划工作区"/);
    assert.match(planPage, /event\.key === 'ArrowRight'/);
    assert.doesNotMatch(planPage, /id: 'schedule'|lbp-panel-schedule|lbp-tab-schedule|<PlanTimeline/);
    assert.match(planPage, /<th scope="col">OP<\/th>\s*<th scope="col">\s*<div className="lbp-assignment-column-heading">\s*<span>Code<\/span>\s*<AssignmentColumnFilter/);
    assert.match(planPage, /id="lbp-edit-code-filter"[\s\S]*id="lbp-edit-station-filter"/);
    assert.match(planPage, /id="lbp-readonly-code-filter"[\s\S]*id="lbp-readonly-station-filter"/);
    assert.match(assignmentColumnFilter, /<search[\s\S]*popover="auto"[\s\S]*<fieldset>[\s\S]*<legend>按 \{label\} 筛选<\/legend>/);
    assert.match(planPage, /filterPlanAssignmentRows\(/);
    assert.match(planPage, /当前筛选没有作业/);
    assert.match(planPage, /scope="col" aria-label=\{`\$\{column\.label\}（秒\/件）`\}>\{column\.shortLabel\}/);
    const descriptionCellStart = planPage.indexOf('<td className="lbp-description-cell">');
    const descriptionCellEnd = planPage.indexOf('</td>', descriptionCellStart);
    assert.doesNotMatch(planPage.slice(descriptionCellStart, descriptionCellEnd), /lbp-item-details/);
    const actionsCellStart = planPage.indexOf('<td className="lbp-actions-cell">', descriptionCellEnd);
    const actionsCellEnd = planPage.indexOf('</td>', actionsCellStart);
    const actionsCell = planPage.slice(actionsCellStart, actionsCellEnd);
    assert.match(actionsCell, /popoverTarget=\{actionDrawerId\}/);
    assert.match(actionsCell, /id=\{actionDrawerId\}\s+popover="auto"\s+className="lbp-row-action-drawer"/);
    assert.match(actionsCell, /aria-label=\{`第 \$\{index \+ 1\} 项行操作`\}/);
    assert.match(actionsCell, /拆分[\s\S]*删除[\s\S]*lbp-item-advanced/);
    assert.doesNotMatch(actionsCell, /<details/);
    assert.match(planPage, /shortLabel: 'Machine'/);
    assert.match(planPage, /formatPlanTime\(timeItem\.standard_time_s\)/);
    assert.match(planPage, /stationCt\.toFixed\(1\)/);
    assert.match(planPage, /wctTimes\[column\.key\]\?\.toFixed\(1\)/);
    assert.match(planPage, /<th scope="col">工位 CT<\/th>/);
    assert.match(planPage, /planCumulativeCtByItemKey/);
    assert.equal((planPage.match(/stationCtByItemKey\.get\(item\.client_key\)/g) ?? []).length, 2);
    assert.match(planPage, /PlanWctTimelineCell/);
    assert.match(planPage, /<dialog[\s\S]*aria-labelledby="lbp-delete-dialog-title"/);
    assert.match(planPage, /<dialog[\s\S]*aria-labelledby="lbp-remove-item-title"/);
    assert.match(planPage, /<textarea[\s\S]*minLength=\{2\}[\s\S]*required/);
    assert.match(planPage, /onClick=\{\(\) => openRemoveItemDialog\(item\.client_key\)\}/);
    assert.match(planPage, /lineBalancePlanItemRemovals/);
    assert.match(planPage, /撤销最近移除/);
    assert.match(planPage, /movePlanItemWithinOperator/);
    assert.match(planPage, /↑ 前移/);
    assert.match(planPage, /↓ 后移/);
    assert.match(planPage, /removed_items: pendingRemovals/);
    assert.match(planPage, /deleteDialogRef\.current\?\.showModal\(\)/);
    assert.match(planPage, /deleteLineBalancePlan/);
    assert.match(planPage, /autoFocus/);
    assert.doesNotMatch(planPage, /operator-wct|OperatorWorkCombinationChart|来源要素 #/);
    assert.match(planPage, /assignPlanItemsToOperator/);
    assert.match(planPage, /设备 · 不分配 OP/);
    assert.match(planPage, /isOperatorAssignablePlanItem/);
    assert.match(planPage, /time_category: machineOnly \? 'machine' : 'work'/);
    assert.doesNotMatch(planPage, /lbp-time-placeholder/);
    assert.match(planPage, /<h2 id="lbp-validation-title">送审校验<\/h2>/);
    assert.doesNotMatch(planPage, /需要处理的问题/);
    assert.doesNotMatch(planPage, /角色说明/);

    const taskDetail = fs.readFileSync(path.resolve(__dirname, '..', 'src/pages/TaskDetailPage.tsx'), 'utf8');
    assert.match(taskDetail, /showActualCharts=\{false\}/);
    assert.doesNotMatch(taskDetail, /planningView\s*===\s*'actual'/);
    const planStyles = fs.readFileSync(path.resolve(__dirname, '..', 'src/styles/line-balance-plan.css'), 'utf8');
    assert.match(planStyles, /\.lbp-chart-grid\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
    assert.match(planStyles, /\.lbp-inline-wct-track/);
    assert.match(planStyles, /\.lbp-balance-svg\s*\{\s*display:\s*block/);
    assert.match(planStyles, /\.lbp-chart-compensation\s*\{\s*stroke:\s*var\(--red\)/);
    assert.match(planStyles, /\.lbp-chart-kpis/);
    assert.match(planStyles, /\.lbp-chart-kpis strong\.is-over-takt\s*\{\s*color:\s*var\(--red\)/);
    assert.match(planStyles, /\.lbp-removal-history-list \.lbp-data-table\s*\{\s*min-width:\s*720px/);
    assert.match(planStyles, /lbp-description-editor \{ display: grid/);
    assert.match(planStyles, /lbp-machine-description \{[\s\S]*text-overflow: ellipsis; white-space: nowrap;/);
    assert.match(planStyles, /th:nth-child\(2\)[^}]*width: 80px/);
    assert.match(planStyles, /td:nth-child\(n \+ 6\):nth-child\(-n \+ 9\) \{ width: 68px/);
    assert.match(planStyles, /td\.lbp-actions-cell \{\s*position: sticky; inset-inline-end: 0/);
    assert.match(planStyles, /\.lbp-bar-machine\s*\{\s*fill:\s*var\(--lbp-wct-machine\)/);
    assert.match(planStyles, /\.lbp-segment-work,\s*\.lbp-bar-station-ct\s*\{\s*fill:\s*var\(--blue\)/);
    assert.match(planStyles, /\.lbp-segment-machine,\s*\.lbp-bar-machine\s*\{\s*fill:\s*var\(--lbp-wct-machine\)/);
    assert.match(planStyles, /\.lbp-page\s*\{[^}]*--lbp-wct-machine:\s*#00c853/);
    assert.match(planPage, /Machine 为设备区间实测时长，不含人员评比与宽放，起止重合时数值仍可能不同/);
    assert.match(planPage, /className=\{`lbp-code-color-row/);
    assert.match(planPage, /className="lbp-code-color-row" style=\{\{ backgroundColor: codeBackground \}\}/);
    assert.match(planStyles, /\.lbp-edit-table\.lbp-wct-assignment-table tbody tr\.lbp-code-color-row > \*,\s*\.lbp-readonly-table\.lbp-wct-assignment-table tbody tr\.lbp-code-color-row > \* \{\s*background-color: inherit;\s*\}/);
    assert.match(planStyles, /\.lbp-data-table thead th \{ background-color: var\(--lbp-wct-table-header-bg, var\(--stone-100\)\)/);
    assert.match(planStyles, /--lbp-wct-table-header-bg: color-mix\(in srgb, var\(--blue\) 16%, var\(--card-solid\)\)/);
    assert.match(planStyles, /\.lbp-edit-table\.lbp-wct-assignment-table th\.lbp-actions-cell,\s*\.lbp-edit-table\.lbp-wct-assignment-table td\.lbp-actions-cell \{ width: 52px/);
    assert.match(planStyles, /\.lbp-edit-table\.lbp-wct-assignment-table tbody tr\.lbp-code-color-row > td\.lbp-actions-cell \{\s*background-color: var\(--stone-100\)/);
    assert.match(planStyles, /\.lbp-row-action-drawer\s*\{[^}]*background: var\(--card-solid\)/);
    assert.match(planStyles, /@supports \(position-area: block-end\)[\s\S]*position-area: block-end span-inline-end;[\s\S]*position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline/);
    assert.match(planStyles, /@supports not \(position-area: block-end\)[\s\S]*inset: auto 12px 12px/);
    assert.match(planStyles, /\.lbp-column-filter-popover\s*\{[^}]*max-inline-size: min\(320px, calc\(100vw - 24px\)\)/);
    assert.match(planStyles, /\.lbp-column-filter-option > input\[type="checkbox"\]\s*\{[^}]*width: 16px; min-width: 16px/);
    assert.match(planStyles, /\.lbp-segment-wait\s*\{\s*fill:\s*var\(--red\)/);
    assert.match(planStyles, /\.lbp-reference-takt\s*\{\s*stroke:\s*var\(--teal\)/);
    assert.match(planStyles, /\.lbp-data-table\.lbp-wct-assignment-table \{\s*width: max-content; min-width: 1160px; table-layout: fixed;/);
    assert.match(planStyles, /--lbp-wct-work: #0080ff/);
    assert.match(planStyles, /--lbp-wct-walk-wait: #ff0000/);
    assert.match(planStyles, /\.lbp-inline-wct-bar[^}]*background:\s*var\(--lbp-wct-work\)/);
    assert.match(planStyles, /\.lbp-wct-swatch\.lbp-category-work \{ background: var\(--lbp-wct-work\); \}/);
    assert.match(planStyles, /\.lbp-wct-swatch\.lbp-category-walk, \.lbp-wct-swatch\.lbp-category-wait \{ background: var\(--lbp-wct-walk-wait\); \}/);
    assert.match(planStyles, /\.lbp-readonly-description/);
    console.log('task-line-balance-chart: inline WCT, cumulative station CT, bulk OP assignment, charts, and task detail passed');
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
