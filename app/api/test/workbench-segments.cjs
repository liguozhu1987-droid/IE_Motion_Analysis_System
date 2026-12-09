/**
 * Multi-segment workbench end-to-end regression.
 * Runs only against the isolated SQLite API and browser served by isolated-run.cjs.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require(path.resolve(__dirname, '../../node_modules/puppeteer-core'));
const ExcelJS = require('exceljs');

delete process.env.HTTP_PROXY;
delete process.env.HTTPS_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';

const BASE = process.env.BASE || 'http://127.0.0.1:3101/api';
const WEB = process.env.WEB_URL || 'http://127.0.0.1:3101';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
let passed = 0;

function check(name, condition, detail = '') {
  assert.ok(condition, `${name}${detail ? `: ${detail}` : ''}`);
  passed += 1;
  console.log(`  PASS ${name}`);
}

function assertIsolated() {
  const base = new URL(BASE);
  const web = new URL(WEB);
  if (process.env.ISOLATED_HARNESS !== '1'
    || base.hostname !== '127.0.0.1'
    || web.hostname !== '127.0.0.1'
    || base.port !== web.port
    || process.env.DB_HOST
    || process.env.DB_NAME) {
    throw new Error('多作业段回归仅允许由隔离 SQLite harness 在本机回环地址运行');
  }
}

async function request(method, route, token, body) {
  const response = await fetch(`${BASE}${route}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data, response };
}

function makeSegment(segmentId, segmentNo, segmentName, desc, actionKey) {
  const cycles = Array.from({ length: 3 }, (_, index) => {
    const cycleId = require('node:crypto').randomUUID();
    return {
      cycle_id: cycleId,
      cycle_no: index + 1,
      segment_id: segmentId,
      good_qty: 1,
      start_ms: index * 1000,
      end_ms: (index + 1) * 1000,
      status: 'normal',
      include_in_stats: true,
    };
  });
  const elements = cycles.map((cycle, index) => ({
    seq: index + 1,
    start_ms: cycle.start_ms,
    dur_s: 1,
    hand: 'R',
    type: '移物',
    desc,
    va_class: 'VA',
    rating: 1,
    allowance: 0.15,
    outlier_flag: 0,
    outlier_reason: '',
    source: 'manual',
    cycle_id: cycle.cycle_id,
    cycle_action_key: actionKey,
    segment_id: segmentId,
  }));
  return {
    segment_id: segmentId,
    segment_no: segmentNo,
    segment_name: segmentName,
    segment_kind: 'per_piece',
    video_id: null,
    is_required: true,
    include_in_ct: true,
    cycles,
    elements,
  };
}

async function createTask(token, lineId, stationId, name) {
  const created = await request('POST', '/tasks', token, {
    line_id: lineId,
    name,
    period_start: new Date().toISOString().slice(0, 10),
    period_end: new Date().toISOString().slice(0, 10),
    round_type: 'baseline',
    station_ids: [stationId],
  });
  assert.equal(created.status, 201, `创建任务失败: ${JSON.stringify(created.data)}`);
  const taskId = created.data.task_id;
  const started = await request('POST', `/tasks/${encodeURIComponent(taskId)}/start`, token, {});
  assert.equal(started.status, 201, `启动任务失败: ${JSON.stringify(started.data)}`);
  return taskId;
}

async function selectSegment(page, segmentId) {
  await page.select('select[aria-label="选择作业段"]', segmentId);
  await page.waitForFunction(
    (expected) => document.querySelector('select[aria-label="选择作业段"]')?.value === expected,
    { timeout: 10000 },
    segmentId,
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
}

async function clickTimelineBlock(page, index) {
  const blocks = await page.$$('.tl-lane .block');
  if (!blocks[index]) throw new Error(`时间线不存在第 ${index + 1} 个动作片段`);
  await blocks[index].click();
  await Promise.all(blocks.map((block) => block.dispose()));
}

async function clickButtonByText(page, text) {
  const buttons = await page.$$('button');
  try {
    for (const button of buttons) {
      const state = await button.evaluate((element) => ({
        text: element.textContent?.trim(),
        visible: element.getClientRects().length > 0,
        disabled: element.disabled,
      }));
      if (state.text === text && state.visible && !state.disabled) {
        await button.click();
        return;
      }
    }
  } finally {
    await Promise.all(buttons.map((button) => button.dispose()));
  }
  throw new Error(`找不到可用按钮：${text}`);
}

async function attachGeneratedVideo(page, color) {
  const generated = await page.evaluate(async (fillColor) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext('2d');
    const stream = canvas.captureStream(12);
    const mimeType = ['video/webm;codecs=vp8', 'video/webm']
      .find((candidate) => MediaRecorder.isTypeSupported(candidate));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    const stopped = new Promise((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }));
      recorder.onerror = (event) => reject(event.error ?? new Error('MediaRecorder failed'));
    });
    const draw = () => {
      context.fillStyle = fillColor;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#ffffff';
      context.font = '24px sans-serif';
      context.fillText(String(Date.now()), 12, 40);
    };
    recorder.start();
    const timer = window.setInterval(draw, 80);
    draw();
    await new Promise((resolve) => setTimeout(resolve, 800));
    recorder.stop();
    const blob = await stopped;
    window.clearInterval(timer);
    stream.getTracks().forEach((track) => track.stop());
    const input = document.querySelector('.wb input[type="file"]');
    if (!input) throw new Error('未找到工作台视频文件输入框');
    const file = new File([blob], `segment-${fillColor.slice(1)}.webm`, { type: blob.type });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { type: blob.type, size: blob.size };
  }, color);
  assert.ok(generated.size > 1000, `浏览器未生成有效测试视频: ${JSON.stringify(generated)}`);
  await page.waitForFunction(() => {
    const video = document.querySelector('.wb-screen video');
    return video && video.currentSrc.startsWith('blob:') && video.duration > 0;
  }, { timeout: 30000 });
  return page.$eval('.wb-screen video', (video) => video.currentSrc);
}

async function editSegmentDraft(page, desc) {
  const count = await page.$$eval('.tl-lane .block', (blocks) => blocks.length);
  assert.equal(count, 3, `期望当前作业段有 3 个循环动作片段，实际 ${count}`);
  for (let index = 0; index < count; index += 1) {
    await clickTimelineBlock(page, index);
    await page.$eval('.wb-desc', (input) => input.focus());
    await page.keyboard.down('Control');
    await page.keyboard.press('A');
    await page.keyboard.up('Control');
    await page.keyboard.type(desc);
    await page.waitForFunction(
      (expected) => document.querySelector('.wb-desc')?.value === expected,
      { timeout: 5000 },
      desc,
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 1200));
}

async function main() {
  assertIsolated();
  const login = await request('POST', '/auth/login', null, { username: 'admin', password: '123456' });
  assert.equal(login.status, 200, `隔离管理员登录失败: ${JSON.stringify(login.data)}`);
  const token = login.data.accessToken;
  check('隔离管理员登录', Boolean(token && login.data.refreshToken));

  const stations = await request('GET', '/stations', token);
  assert.equal(stations.status, 200, `读取隔离工位失败: ${JSON.stringify(stations.data)}`);
  const station = stations.data.find((item) => item.station_id === 'L01-ST01') ?? stations.data[0];
  assert.ok(station?.station_id && station?.line_id, '隔离种子中没有可用工位');
  const suffix = Date.now().toString(36).slice(-6).toUpperCase();
  const taskId = await createTask(token, station.line_id, station.station_id, `多作业段端到端-${suffix}`);
  check('隔离任务创建并启动', Boolean(taskId));

  const firstId = require('node:crypto').randomUUID();
  const secondId = require('node:crypto').randomUUID();
  const payload = {
    task_id: taskId,
    cycle_count: 3,
    cv: 0,
    segments: [
      makeSegment(firstId, 1, '左侧焊接', '移物 左侧焊接帘布', 'left-action'),
      makeSegment(secondId, 2, '右侧焊接', '移物 右侧焊接帘布', 'right-action'),
    ],
  };
  const validation = await request(
    'POST', `/stations/${station.station_id}/elements/validate`, token, payload,
  );
  assert.equal(validation.status, 201, `多段校验接口失败: ${JSON.stringify(validation.data)}`);
  check('两段分别通过样本与循环校验', validation.data.errors.length === 0,
    JSON.stringify(validation.data.errors));
  const seeded = await request(
    'POST', `/stations/${station.station_id}/elements/submit`, token, payload,
  );
  assert.equal(seeded.status, 201, `多段初始化提交失败: ${JSON.stringify(seeded.data)}`);
  const saved = await request(
    'GET', `/stations/${station.station_id}/elements?task_id=${encodeURIComponent(taskId)}`, token,
  );
  assert.equal(saved.status, 200, `读取已提交作业段失败: ${JSON.stringify(saved.data)}`);
  check('服务端保存两段及各自的 3 个循环/动作观测',
    saved.data.segments.length === 2
      && saved.data.segments[0].cycles.length === 3
      && saved.data.segments[0].elements.length === 3
      && saved.data.segments[1].cycles.length === 3
      && saved.data.segments[1].elements.length === 3);

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: false,
    userDataDir: path.join(path.dirname(process.env.DB_PATH), 'chrome-workbench-segments'),
    defaultViewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
    args: ['--no-first-run', '--window-size=1480,940'],
  });
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error.message).slice(0, 300)));
    await page.evaluateOnNewDocument((refreshToken) => {
      localStorage.setItem('ie_refresh_token', refreshToken);
      localStorage.setItem('wb-help-seen', '1');
    }, login.data.refreshToken);
    await page.goto(
      `${WEB}/?workbench-segments=${Date.now()}#/workbench/${encodeURIComponent(station.station_id)}?task_id=${encodeURIComponent(taskId)}`,
      { waitUntil: 'networkidle0', timeout: 60000 },
    );
    try {
      await page.waitForSelector('.wb-segment-inline select', { timeout: 30000 });
    } catch (error) {
      const state = await page.evaluate(() => ({
        title: document.title,
        hash: location.hash,
        body: document.body.innerText.slice(0, 1200),
      }));
      throw new Error(`工作台段选择器未出现: ${JSON.stringify(state)}; ${error.message}`);
    }
    await page.waitForSelector('.tl-lane .block', { timeout: 30000 });
    const optionIds = await page.$$eval(
      'select[aria-label="选择作业段"] option',
      (options) => options.map((option) => option.value),
    );
    check('工作台载入两段且各段独立可选',
      optionIds.length === 2 && optionIds.includes(firstId) && optionIds.includes(secondId));

    await selectSegment(page, firstId);
    const firstVideoUrl = await attachGeneratedVideo(page, '#ad4b3b');
    await selectSegment(page, secondId);
    const blankOnSecond = await page.evaluate(
      () => !document.querySelector('.wb-screen video')?.currentSrc,
    );
    check('切换作业段不串用上一段视频', blankOnSecond);
    const secondVideoUrl = await attachGeneratedVideo(page, '#287c63');
    check('两段分别保留不同视频源', firstVideoUrl !== secondVideoUrl);
    await selectSegment(page, firstId);
    const restoredFirstVideo = await page.$eval('.wb-screen video', (video) => video.currentSrc);
    check('段内切换返回后恢复该段视频源', restoredFirstVideo === firstVideoUrl);

    const firstDraft = '移物 左侧焊接帘布（本机草稿）';
    const secondDraft = '移物 右侧焊接帘布（本机草稿）';
    await editSegmentDraft(page, firstDraft);
    await selectSegment(page, secondId);
    await editSegmentDraft(page, secondDraft);
    const reloadLogin = await request('POST', '/auth/login', null, { username: 'admin', password: '123456' });
    assert.equal(reloadLogin.status, 200, `刷新草稿前重新登录失败: ${JSON.stringify(reloadLogin.data)}`);
    await page.evaluateOnNewDocument((refreshToken) => {
      localStorage.setItem('ie_refresh_token', refreshToken);
    }, reloadLogin.data.refreshToken);
    await page.goto(
      `${WEB}/?workbench-segments-restore=${Date.now()}#/workbench/${encodeURIComponent(station.station_id)}?task_id=${encodeURIComponent(taskId)}`,
      { waitUntil: 'networkidle0', timeout: 60000 },
    );
    try {
      await page.waitForSelector('.wb-segment-inline select', { timeout: 30000 });
    } catch (error) {
      const state = await page.evaluate(() => ({
        title: document.title,
        hash: location.hash,
        body: document.body.innerText.slice(0, 1200),
      }));
      throw new Error(`刷新后工作台未恢复: ${JSON.stringify(state)}; ${error.message}`);
    }
    await page.waitForSelector('.tl-lane .block', { timeout: 30000 });
    await selectSegment(page, firstId);
    await clickTimelineBlock(page, 0);
    const restoredFirstDraft = await page.$eval('.wb-desc', (input) => input.value);
    check('刷新后恢复第一段本机草稿', restoredFirstDraft === firstDraft);
    await selectSegment(page, secondId);
    await clickTimelineBlock(page, 0);
    const restoredSecondDraft = await page.$eval('.wb-desc', (input) => input.value);
    check('刷新后恢复第二段本机草稿', restoredSecondDraft === secondDraft);

    await clickButtonByText(page, '校验');
    await page.waitForFunction(
      () => document.body.innerText.includes('校验通过'),
      { timeout: 30000 },
    );
    check('工作台对所有作业段执行校验', true);
    await clickButtonByText(page, '提交分解');
    await page.waitForFunction(
      () => document.body.innerText.includes('提交成功：'),
      { timeout: 30000 },
    );
    check('工作台整工位多段提交成功', true);
    check('多段工作台无页面运行时错误', pageErrors.length === 0, pageErrors.join('; '));
  } finally {
    await browser.close();
  }

  const stationAnalysis = await request(
    'GET', `/stations/${station.station_id}/analysis?task_id=${encodeURIComponent(taskId)}`, token,
  );
  assert.equal(stationAnalysis.status, 200, `多段工位分析失败: ${JSON.stringify(stationAnalysis.data)}`);
  const stationSegments = stationAnalysis.data.segment_metrics?.segments ?? [];
  check('工位分析保留分段样本且不跨段合并',
    stationSegments.length === 2
      && stationSegments[0].metrics.sample_count === 3
      && stationSegments[1].metrics.sample_count === 3
      && stationAnalysis.data.segment_metrics.composite_sample_count === null
      && stationAnalysis.data.segment_metrics.standard_ct_average === 2.3);

  const lineAnalysis = await request(
    'GET',
    `/lines/${station.line_id}/analysis?task_id=${encodeURIComponent(taskId)}&source=manual`,
    token,
  );
  assert.equal(lineAnalysis.status, 200, `多段线平衡分析失败: ${JSON.stringify(lineAnalysis.data)}`);
  const lineSegments = lineAnalysis.data.segment_metrics_by_station?.[station.station_id]?.segments ?? [];
  check('线平衡采用完整工位 CT 并携带分段口径',
    lineAnalysis.data.rows.length === 1
      && Math.abs(Number(lineAnalysis.data.totals.ct_s) - 2.3) < 0.02
      && lineSegments.length === 2
      && lineAnalysis.data.balance_rate === 100);

  const exportResponse = await fetch(
    `${BASE}/export/batch.xlsx?line_id=${encodeURIComponent(station.line_id)}&task_id=${encodeURIComponent(taskId)}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  assert.equal(exportResponse.status, 200, `多段批量导出失败: HTTP ${exportResponse.status}`);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await exportResponse.arrayBuffer()));
  const summary = workbook.getWorksheet('06_作业段汇总');
  const observations = workbook.getWorksheet('05_循环观测明细');
  check('批量导出含分段汇总和循环明细',
    Boolean(summary && observations)
      && summary.getCell(5, 4).value === '左侧焊接'
      && summary.getCell(6, 4).value === '右侧焊接'
      && Number(summary.getCell(5, 8).value) === 3
      && Number(summary.getCell(6, 8).value) === 3
      && observations.rowCount >= 10);

  const legacyTaskId = await createTask(
    token, station.line_id, station.station_id, `单段兼容回归-${suffix}`,
  );
  const legacyPayload = {
    task_id: legacyTaskId,
    cycle_count: 15,
    cv: 0.05,
    elements: [{
      seq: 1,
      start_ms: 0,
      dur_s: 1,
      hand: 'B',
      type: '移物',
      desc: '移物 传统单段取放零件',
      va_class: 'VA',
      rating: 1,
      allowance: 0.15,
      outlier_flag: 0,
      outlier_reason: '',
    }],
  };
  const legacySubmit = await request(
    'POST', `/stations/${station.station_id}/elements/submit`, token, legacyPayload,
  );
  assert.equal(legacySubmit.status, 201, `旧版单段提交失败: ${JSON.stringify(legacySubmit.data)}`);
  const legacyAnalysis = await request(
    'GET', `/stations/${station.station_id}/analysis?task_id=${encodeURIComponent(legacyTaskId)}`, token,
  );
  assert.equal(legacyAnalysis.status, 200, `旧版单段分析失败: ${JSON.stringify(legacyAnalysis.data)}`);
  check('旧版顶层 elements 提交与分析继续兼容',
    legacyAnalysis.data.elements.some((element) => element.desc === '移物 传统单段取放零件'));
}

main()
  .catch((error) => {
    console.error(`FAIL ${error.stack || error.message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    console.log(`结果：${passed} 通过 / ${process.exitCode ? 1 : 0} 失败`);
  });
