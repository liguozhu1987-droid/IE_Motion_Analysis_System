const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-workbench-csv-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/workbench-csv.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\r' && text[index + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      index += 1;
    } else {
      cell += char;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

try {
  const { buildWorkbenchDraftCsv } = require(output);
  const rows = parseCsv(buildWorkbenchDraftCsv({
    stationCode: 'QR-01',
    version: 3,
    elements: [
      {
        seq: 2, start_ms: 1500, dur_s: 1.25, hand: 'R', type: '拿取',
        desc: '拿取, "样件"\n放入工装', va_class: 'VA', va_reason: '装入产品的物料',
        outlier_flag: 1, outlier_reason: '', rating: 1.1, allowance: 0.15,
        rated: 'batch', source: 'ai_assisted', cycle_id: 'cycle-1',
        machine_enabled: true, machine_desc: '设备压合', machine_start_ms: 1800, machine_end_ms: 2700,
      },
      {
        seq: 1, start_ms: 0, dur_s: 0.1, hand: 'L', type: '伸手', desc: '取料',
        va_class: 'RNVA', outlier_flag: 0, outlier_reason: '',
        rating: 1, allowance: 0.15, source: 'manual',
      },
      {
        seq: 3, start_ms: 2500, dur_s: 10, hand: 'B', type: '其他', desc: '整理包装箱',
        va_class: 'RNVA', outlier_flag: 0, rating: 1, allowance: 0.15,
        activity_kind: 'periodic', frequency_qty: 10, frequency_unit: 'piece',
      },
    ],
    cycles: [{
      cycle_id: 'cycle-1', cycle_no: 1,
    }],
    standardTime: (element) => element.activity_kind === 'periodic'
      ? 1.15
      : Math.round(element.dur_s * element.rating * (1 + element.allowance) * 100) / 100,
  }));
  const header = rows[0];
  const first = rows[1];
  const second = rows[2];
  const third = rows[3];
  const index = (name) => header.indexOf(name);
  let pass = 0;
  const ok = (name, condition) => {
    assert.ok(condition, name);
    pass += 1;
    console.log('  ok  ', name);
  };

  ok('动作主数据先于循环上下文，且循环信息按时间研究顺序排列',
    index('序号') < index('起点ms')
      && index('起点ms') < index('手别')
      && index('单件标准工时') < index('循环号')
      && header.length === 27
      && header[18] === '要素来源'
      && header[19] === '循环号'
      && header[20] === '作业类别'
      && header[21] === '周期频次'
      && header[22] === '设备作业内容'
      && header[25] === '设备运行时长s'
      && header[26] === '等待时人员状态'
      && rows.every((row) => row.length === 27));
  ok('导入兼容必需列名保持不变',
    ['序号', '作业主体', '手别', '类型', '描述', '时长s', 'VA类别', '异常标记', '异常原因', '评比', '宽放']
      .every((name) => index(name) >= 0));
  ok('动作按起点排序并导出止点、标准工时与评定状态',
    first[index('序号')] === '1'
      && first[index('起点ms')] === '0'
      && first[index('止点ms')] === '100'
      && first[index('评定状态')] === '未评定'
      && first[index('单件标准工时')] === '0.12');
  ok('无循环关联显式标记且可选字段不留空',
    first[index('循环号')] === '未分循环'
      && first.every((value) => value.length > 0));
  ok('VA 理由、异常理由、来源与循环号保留，T 列起的循环附加信息不再导出',
    second[index('VA改判理由')] === '装入产品的物料'
      && second[index('异常原因')] === '未填写'
      && second[index('要素来源')] === 'AI辅助'
      && second[index('循环号')] === '1'
      && second[index('设备作业内容')] === '设备压合'
      && second[index('设备起点ms')] === '1800'
      && second[index('设备止点ms')] === '2700'
      && second[index('设备运行时长s')] === '0.9'
      && second[index('等待时人员状态')] === '—'
      && third[index('作业类别')] === '周期作业'
      && third[index('周期频次')] === '每 10 件'
      && !['循环起点ms', '循环止点ms', '循环状态', '纳入统计', '循环原因',
        '模板ID', '模板名称', '样本覆盖理由'].some((name) => index(name) >= 0));
  const savedReasonRows = parseCsv(buildWorkbenchDraftCsv({
    stationCode: 'QR-01',
    elements: [{
      seq: 1, start_ms: 0, dur_s: 1, hand: 'R', type: '拿取',
      desc: '拿取塑料件 [VA改判|原:RNVA|新:VA|理由:装入产品的物料|人:IE|2026-12-04]',
      va_class: 'VA', outlier_flag: 0, rating: 1, allowance: 0.15,
    }],
    cycles: [],
    standardTime: () => 1.15,
  }));
  ok('已提交要素从 VA 改判审计标记还原理由列', savedReasonRows[1][index('VA改判理由')] === '装入产品的物料');
  const machineRows = parseCsv(buildWorkbenchDraftCsv({
    stationCode: 'QR-01',
    elements: [{
      seq: 1, start_ms: 1000, dur_s: 6, actor_kind: 'machine', hand: 'B',
      type: '机器自动', desc: '设备自动压合', va_class: 'NVA', outlier_flag: 0,
    }],
    cycles: [],
    standardTime: () => { throw new Error('machine rows must not request personnel standard time'); },
  }));
  ok('独立设备主体导出时无手别、评比或人员标准工时',
    machineRows[1][index('作业主体')] === '设备'
      && machineRows[1][index('手别')] === '—'
      && machineRows[1][index('评比')] === '—'
      && machineRows[1][index('单件标准工时')] === '—'
      && machineRows[1][index('设备作业内容')] === '设备自动压合'
      && machineRows[1][index('设备运行时长s')] === '6');
  ok('CSV 带 BOM 且逗号、双引号、换行可无损往返',
    parseCsv(buildWorkbenchDraftCsv({
      stationCode: 'QR-01',
      elements: [{
        seq: 1, start_ms: 0, dur_s: 1, hand: 'R', type: '拿取',
        desc: 'A, "B"\nC', va_class: 'VA', outlier_flag: 0,
        rating: 1, allowance: 0.15,
      }],
      cycles: [],
      standardTime: () => 1.15,
    }).replace(/^\uFEFF/, ''))[1][index('描述')] === 'A, "B"\nC');

  console.log(`\n结果: ${pass} 通过 / 0 失败`);
} finally {
  delete require.cache[require.resolve(output)];
  fs.unlinkSync(output);
}
