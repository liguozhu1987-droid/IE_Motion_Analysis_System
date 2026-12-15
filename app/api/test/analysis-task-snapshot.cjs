const assert = require('node:assert/strict');

delete process.env.HTTP_PROXY;
delete process.env.HTTPS_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';

const BASE = process.env.BASE || 'http://127.0.0.1:3101/api';

function assertIsolated() {
  const url = new URL(BASE);
  if (process.env.ISOLATED_HARNESS !== '1' || url.hostname !== '127.0.0.1') {
    throw new Error('分析快照回归仅允许由隔离 SQLite harness 在本机回环地址运行');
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
  return { status: response.status, data };
}

async function main() {
  assertIsolated();
  const login = await request('POST', '/auth/login', null, { username: 'admin', password: '123456' });
  assert.equal(login.status, 200, `隔离管理员登录失败: ${JSON.stringify(login.data)}`);
  const token = login.data.accessToken;
  const stationResponse = await request('GET', '/stations', token);
  assert.equal(stationResponse.status, 200, `读取产线失败: ${JSON.stringify(stationResponse.data)}`);
  const lineId = stationResponse.data[0]?.line_id;
  assert.ok(lineId, '隔离种子中没有可用产线');

  const suffix = Date.now().toString(36).slice(-6).toUpperCase();
  const existingStationIds = new Set(stationResponse.data.map((station) => station.station_id));
  let stationNumber = 99;
  while (stationNumber >= 12 && [0, 1, 2].some((offset) =>
    existingStationIds.has(`${lineId}-ST${String(stationNumber - offset).padStart(2, '0')}`))) {
    stationNumber -= 3;
  }
  assert.ok(stationNumber >= 12, '没有可用于隔离快照测试的连续工位编码');
  const stationIds = [0, 1, 2].map((offset) => `${lineId}-ST${String(stationNumber - offset).padStart(2, '0')}`);
  for (const [index, stationId] of stationIds.entries()) {
    const created = await request('POST', '/stations', token, {
      station_id: stationId, line_id: lineId, name: `快照验证工位${index + 1}`, tt: 10,
    });
    assert.equal(created.status, 201, `创建工位失败: ${JSON.stringify(created.data)}`);
  }

  const taskResponse = await request('POST', '/tasks', token, {
    line_id: lineId,
    name: `产线分析快照验证-${suffix}`,
    no_project: true,
    period_start: '2026-11-01',
    period_end: '2026-11-05',
    round_type: 'baseline',
    station_ids: stationIds,
  });
  assert.equal(taskResponse.status, 201, `创建任务失败: ${JSON.stringify(taskResponse.data)}`);
  const taskId = taskResponse.data.task_id;
  const taskDetail = await request('GET', `/tasks/${encodeURIComponent(taskId)}`, token);
  assert.equal(taskDetail.status, 200, `读取任务工位顺序失败: ${JSON.stringify(taskDetail.data)}`);
  const started = await request('POST', `/tasks/${encodeURIComponent(taskId)}/start`, token, {});
  assert.equal(started.status, 201, `启动任务失败: ${JSON.stringify(started.data)}`);
  assert.equal(started.data.status, 'active');

  const elements = (duration) => [{
    seq: 1, start_ms: 0, dur_s: duration, hand: 'R', type: '移物',
    desc: '取件', va_class: 'VA', rating: 1, allowance: 0.15,
    outlier_flag: 0, outlier_reason: '',
  }];
  for (const [stationId, duration] of [[stationIds[0], 3], [stationIds[2], 4]]) {
    const submitted = await request('POST', `/stations/${stationId}/elements/submit`, token, {
      task_id: taskId, cycle_count: 15, cv: 0.05, elements: elements(duration),
    });
    assert.equal(submitted.status, 201, `提交 v1 要素失败: ${JSON.stringify(submitted.data)}`);
  }

  const retest = await request(
    'POST', `/stations/${stationIds[0]}/retest?task_id=${encodeURIComponent(taskId)}`, token, {},
  );
  assert.equal(retest.status, 201, `工位复测失败: ${JSON.stringify(retest.data)}`);
  assert.equal(Number(retest.data.version), 2);
  const v2 = await request('POST', `/stations/${stationIds[0]}/elements/submit`, token, {
    task_id: taskId, bol_version: 2, cycle_count: 15, cv: 0.05,
    elements: elements(20).map((element) => ({ ...element, source: 'ai_assisted' })),
  });
  assert.equal(v2.status, 201, `提交 v2 要素失败: ${JSON.stringify(v2.data)}`);

  const stationAnalysis = await request(
    'GET', `/stations/${stationIds[0]}/analysis?task_id=${encodeURIComponent(taskId)}`, token,
  );
  assert.equal(stationAnalysis.status, 200, `工位分析失败: ${JSON.stringify(stationAnalysis.data)}`);
  assert.equal(Number(stationAnalysis.data.station.version), 1, '工位分析未使用任务锁定的 v1');

  const lineAnalysis = await request(
    'GET', `/lines/${lineId}/analysis?task_id=${encodeURIComponent(taskId)}&source=manual`, token,
  );
  assert.equal(lineAnalysis.status, 200, `产线分析失败: ${JSON.stringify(lineAnalysis.data)}`);
  assert.equal(lineAnalysis.data.expected_station_count, 3);
  assert.deepEqual(lineAnalysis.data.source_station_counts, { manual: 2, ai_assisted: 0 });
  assert.ok(lineAnalysis.data.source_missing_station_ids, '接口未返回来源缺失工位明细');
  const expectedRows = taskDetail.data.stations.filter((station) =>
    [stationIds[0], stationIds[2]].includes(station.station_id));
  assert.deepEqual(lineAnalysis.data.rows.map((row) => row.station_id), expectedRows.map((station) => station.station_id));
  assert.deepEqual(lineAnalysis.data.rows.map((row) => row.seq_no), expectedRows.map((station) => Number(station.seq_no)));
  assert.deepEqual(lineAnalysis.data.rows.map((row) => Number(row.version)), [1, 1]);
  assert.deepEqual(lineAnalysis.data.source_missing_station_ids.manual, [stationIds[1]]);
  assert.deepEqual(lineAnalysis.data.missing_station_ids, [stationIds[1]]);

  const selectedBefore = await request(
    'GET', `/stations/${stationIds[0]}/elements?task_id=${encodeURIComponent(taskId)}`, token,
  );
  assert.equal(selectedBefore.status, 200);
  assert.equal(Number(selectedBefore.data.version), 1, '未确认 AI 候选 v2 不应自动成为分析依据');
  assert.equal(selectedBefore.data.elements.length, 1);
  assert.notEqual(selectedBefore.data.elements[0].source, 'ai_assisted');

  const manualFinding = await request(
    'POST',
    `/stations/${stationIds[0]}/ai-waste/manual/findings?task_id=${encodeURIComponent(taskId)}`,
    token,
    { waste_type: '动作浪费', evidence: '取件动作重复且路径可优化', element_seqs: [1], route: 'pool' },
  );
  assert.equal(manualFinding.status, 201, `任务内人工浪费点录入失败: ${JSON.stringify(manualFinding.data)}`);
  assert.equal(manualFinding.data.batch_id ? true : false, true, '人工浪费点应归属任务批次载体');
  const manualIssue = await request(
    'POST',
    `/stations/${stationIds[0]}/ai-waste/manual/issues?task_id=${encodeURIComponent(taskId)}`,
    token,
    { waste_type: '动作浪费', problem: '取件动作存在可合并或简化的重复路径', ecrs: 'S', suggestion: '调整料架位置并简化取件动作', element_seqs: [1] },
  );
  assert.equal(manualIssue.status, 201, `任务内人工浪费问题录入失败: ${JSON.stringify(manualIssue.data)}`);

  const taskOneItems = await request(
    'GET',
    `/stations/${stationIds[0]}/ai-waste/items?scope=latest&origin=all&source=manual&task_id=${encodeURIComponent(taskId)}`,
    token,
  );
  assert.equal(taskOneItems.status, 200);
  assert.ok(taskOneItems.data.findings.some((item) =>
    item.batch_id === manualFinding.data.batch_id), '当前任务应读取本次人工浪费点');
  assert.ok(taskOneItems.data.issues.some((item) =>
    item.batch_id === manualIssue.data.batch_id), '当前任务应读取本次人工浪费问题');

  const taskTwoResponse = await request('POST', '/tasks', token, {
    line_id: lineId,
    name: `同工位隔离任务-${suffix}`,
    no_project: true,
    station_ids: [stationIds[0]],
  });
  assert.equal(taskTwoResponse.status, 201, `创建同工位第二任务失败: ${JSON.stringify(taskTwoResponse.data)}`);
  const taskTwoId = taskTwoResponse.data.task_id;
  await request('POST', `/tasks/${encodeURIComponent(taskTwoId)}/start`, token, {});
  const taskTwoItems = await request(
    'GET',
    `/stations/${stationIds[0]}/ai-waste/items?scope=latest&origin=all&source=manual&task_id=${encodeURIComponent(taskTwoId)}`,
    token,
  );
  assert.equal(taskTwoItems.status, 200);
  assert.equal(taskTwoItems.data.findings.length, 0, '第二任务不得读取第一任务人工浪费点');
  assert.equal(taskTwoItems.data.issues.length, 0, '第二任务不得读取第一任务人工浪费问题');
  const candidateView = await request(
    'GET', `/stations/${stationIds[0]}/elements?version=2&task_id=${encodeURIComponent(taskId)}`, token,
  );
  assert.equal(candidateView.status, 200);
  assert.equal(String(candidateView.data.elements[0].source), 'ai_assisted');
  const selectedVersionCase = await request(
    'POST', `/stations/${stationIds[0]}/cases?task_id=${encodeURIComponent(taskId)}`, token, {
      element_source: 'manual',
      producer: 'manual',
      element_seqs: [1],
      waste_type: '动作浪费',
      ecrs: 'S',
      measure: '保持任务选定的手工版本',
    },
  );
  assert.equal(selectedVersionCase.status, 201, `Case 未使用任务选定的 v1: ${JSON.stringify(selectedVersionCase.data)}`);
  assert.equal(Number(selectedVersionCase.data.bol_version), 1, 'Case 不应引用未确认的全局 v2');
  assert.equal(selectedVersionCase.data.task_id, taskId);
  const selectedVersionSuggestions = await request(
    'POST', `/stations/${stationIds[0]}/suggestions/generate?task_id=${encodeURIComponent(taskId)}&source=manual`,
    token, {},
  );
  assert.equal(selectedVersionSuggestions.status, 201, `任务选定版本规则建议失败: ${JSON.stringify(selectedVersionSuggestions.data)}`);
  assert.equal(Number(selectedVersionSuggestions.data.version), 1, '规则建议应基于任务选定的 v1');

  const confirmCandidate = await request(
    'POST', `/tasks/${encodeURIComponent(taskId)}/stations/${encodeURIComponent(stationIds[0])}/analysis-version`,
    token, { bol_version: 2, element_source: 'ai_assisted' },
  );
  assert.equal(confirmCandidate.status, 201, `确认 AI 候选失败: ${JSON.stringify(confirmCandidate.data)}`);
  const selectedAfter = await request(
    'GET', `/stations/${stationIds[0]}/elements?task_id=${encodeURIComponent(taskId)}`, token,
  );
  assert.equal(selectedAfter.status, 200);
  assert.equal(Number(selectedAfter.data.version), 2, '确认后未切换任务分析依据');
  const caseHistory = await request(
    'GET', `/stations/${stationIds[0]}/cases?task_id=${encodeURIComponent(taskId)}`, token,
  );
  assert.equal(caseHistory.status, 200, `旧版 Case 不可查询: ${JSON.stringify(caseHistory.data)}`);
  const preservedCase = caseHistory.data.items.find((item) => item.case_id === selectedVersionCase.data.case_id);
  assert.ok(preservedCase, '切换版本后旧 Case 应继续可查');
  assert.equal(preservedCase.needs_review, true, '旧版本 Case 应标记待复核');
  assert.equal(Number(preservedCase.selected_bol_version), 2);
  const caseDetail = await request('GET', `/improvement-cases/${selectedVersionCase.data.case_id}`, token);
  assert.equal(caseDetail.status, 200);
  assert.equal(caseDetail.data.needs_review, true, 'Case 详情应显示待复核状态');

  console.log('PASS: 工位与产线分析使用任务锁定版本；工序顺序、来源覆盖和缺失工位正确。');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
