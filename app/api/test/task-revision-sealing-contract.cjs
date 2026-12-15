/**
 * Task revision sealing API contract.
 *
 * Run only through isolated-run.cjs; all writes use a disposable SQLite database:
 *   node test/isolated-run.cjs task-revision-sealing
 */
const API = process.env.BASE || 'http://127.0.0.1:3001/api';
const PASSWORD = '123456';

async function request(method, path, token, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data, text };
}

function expectStatus(name, response, expected) {
  if (response.status !== expected) {
    throw new Error(`${name}: expected HTTP ${expected}, got ${response.status}: ${JSON.stringify(response.data)}`);
  }
  console.log(`  PASS ${name}`);
}

async function main() {
  const login = await request('POST', '/auth/login', null, { username: 'admin', password: PASSWORD });
  expectStatus('admin login', login, 200);
  const token = login.data?.accessToken;
  if (!token) throw new Error('admin login response has no access token');

  const station = await request('GET', '/stations/L01-ST01', token);
  expectStatus('seed station is available', station, 200);

  const task = await request('POST', '/tasks', token, {
    line_id: station.data.line_id,
    name: `Revision sealing ${Date.now()}`,
    no_project: true,
    station_ids: ['L01-ST01'],
  });
  expectStatus('create draft task', task, 201);
  const taskId = task.data?.task_id;
  if (!taskId) throw new Error('task response has no task_id');
  const taskPath = encodeURIComponent(taskId);

  const started = await request('POST', `/tasks/${taskPath}/start`, token, {});
  expectStatus('start task', started, 201);

  const baselineSelection = await request(
    'POST',
    `/tasks/${taskPath}/stations/L01-ST01/analysis-version`,
    token,
    { bol_version: 1, element_source: 'manual' },
  );
  expectStatus('active task baseline is immutable', baselineSelection, 409);

  const elements = [
    { seq: 1, start_ms: 0, dur_s: 2.0, hand: 'R', type: '持住', desc: '手持住扶壳体', va_class: 'NVA', rating: 1, allowance: 0.15 },
    { seq: 2, start_ms: 2000, dur_s: 2.8, hand: 'R', type: '移物', desc: '取前壳', va_class: 'VA', rating: 1, allowance: 0.15 },
    { seq: 3, start_ms: 4800, dur_s: 2.5, hand: 'R', type: '寻找', desc: '目视寻找料件', va_class: 'RNVA', rating: 1, allowance: 0.15 },
    { seq: 4, start_ms: 7300, dur_s: 2.0, hand: 'L', type: '可避免延迟', desc: '等待上件', va_class: 'NVA', rating: 1, allowance: 0.15, wait_mode: 'must_attend' },
  ];
  const firstSubmit = await request('POST', '/stations/L01-ST01/elements/submit', token, {
    task_id: taskId, bol_version: 1, cycle_count: 15, cv: 0.05, elements,
  });
  expectStatus('empty baseline accepts its first submission', firstSubmit, 201);

  const baseline = await request(
    'GET',
    `/stations/L01-ST01/elements?task_id=${taskPath}&version=1`,
    token,
  );
  expectStatus('read submitted baseline', baseline, 200);
  if (baseline.data?.elements?.length !== 4) {
    throw new Error(`expected 4 baseline elements, got ${baseline.data?.elements?.length}`);
  }
  const elementId = baseline.data.elements[0].element_id;
  if (!elementId) throw new Error('baseline element has no element_id');

  const baselineCase = await request('POST', `/stations/L01-ST01/cases?task_id=${taskPath}`, token, {
    task_id: taskId,
    element_source: 'manual',
    producer: 'manual',
    element_seqs: [1],
    waste_type: 'motion',
    ecrs: 'E',
    measure: '合并取料与放置动作以缩短搬运距离',
  });
  expectStatus('create a measure linked to the locked baseline', baselineCase, 201);
  const lineOptions = await request(
    'GET',
    `/stations/L01-ST01/compare/line-options?task_id=${taskPath}`,
    token,
  );
  expectStatus('read baseline-linked measures in the line scenario', lineOptions, 200);
  const baselineMeasures = lineOptions.data?.stations?.[0]?.linked_measures;
  if (baselineMeasures?.length !== 1
      || baselineMeasures[0].case_id !== baselineCase.data?.case_id
      || baselineMeasures[0].status !== 'pending') {
    throw new Error(`expected the baseline-linked pending measure, got ${JSON.stringify(baselineMeasures)}`);
  }
  console.log('  PASS only the exact task/station/source/baseline-linked measure is exposed');

  const duplicateSubmit = await request('POST', '/stations/L01-ST01/elements/submit', token, {
    task_id: taskId, bol_version: 1, cycle_count: 15, cv: 0.05, elements: elements.slice(0, 2),
  });
  expectStatus('submitted baseline cannot be overwritten', duplicateSubmit, 409);

  const vaEdit = await request(
    'PATCH',
    `/stations/L01-ST01/elements/${encodeURIComponent(elementId)}/va-class`,
    token,
    { task_id: taskId, va_class: 'VA', reason: 'sealed baseline regression' },
  );
  expectStatus('submitted baseline cannot be reclassified', vaEdit, 409);
  const vaConfirm = await request(
    'POST',
    `/stations/L01-ST01/elements/${encodeURIComponent(elementId)}/va-confirm`,
    token,
    { task_id: taskId, va_class: 'VA' },
  );
  expectStatus('submitted baseline cannot be reconfirmed', vaConfirm, 409);

  const csvExport = await request(
    'GET',
    `/stations/L01-ST01/elements/export?task_id=${taskPath}`,
    token,
  );
  expectStatus('export baseline CSV', csvExport, 200);
  const csvImport = await request('POST', '/stations/L01-ST01/elements/import', token, {
    task_id: taskId,
    csv: csvExport.text,
  });
  expectStatus('CSV import cannot overwrite submitted baseline', csvImport, 409);

  const retest = await request(
    'POST',
    `/stations/L01-ST01/retest?task_id=${taskPath}`,
    token,
    {},
  );
  expectStatus('start a new retest revision', retest, 201);
  if (Number(retest.data?.version) !== 2) throw new Error(`expected retest v2, got ${retest.data?.version}`);

  const retestSubmit = await request('POST', '/stations/L01-ST01/elements/submit', token, {
    task_id: taskId, bol_version: 2, cycle_count: 15, cv: 0.05, elements,
  });
  expectStatus('empty retest revision accepts its first submission', retestSubmit, 201);
  const taskVersions = await request(
    'GET',
    `/stations/L01-ST01/versions?task_id=${taskPath}`,
    token,
  );
  expectStatus('task version list includes submitted retest revision', taskVersions, 200);
  const listedRetest = taskVersions.data?.find((version) => Number(version.version) === 2);
  if (!listedRetest || Number(listedRetest.element_count) !== elements.length || !listedRetest.is_current) {
    throw new Error(`expected task v2 to be listed as the current submitted revision, got ${JSON.stringify(taskVersions.data)}`);
  }
  const revisedLineOptions = await request(
    'GET',
    `/stations/L01-ST01/compare/line-options?task_id=${taskPath}`,
    token,
  );
  expectStatus('line scenario exposes submitted retest revision', revisedLineOptions, 200);
  if (!revisedLineOptions.data?.stations?.[0]?.available_versions?.includes(2)) {
    throw new Error(`expected task line comparison to offer v2, got ${JSON.stringify(revisedLineOptions.data?.stations?.[0]?.available_versions)}`);
  }
  const retestOverwrite = await request('POST', '/stations/L01-ST01/elements/submit', token, {
    task_id: taskId, bol_version: 2, cycle_count: 15, cv: 0.05, elements: elements.slice(0, 2),
  });
  expectStatus('submitted retest revision cannot be overwritten', retestOverwrite, 409);

  const baselineAfterRetest = await request(
    'GET',
    `/stations/L01-ST01/elements?task_id=${taskPath}&version=1`,
    token,
  );
  expectStatus('baseline remains readable after retest', baselineAfterRetest, 200);
  if (baselineAfterRetest.data?.elements?.length !== 4
    || baselineAfterRetest.data.elements.some((element) => element.source !== 'manual')) {
    throw new Error('baseline contents changed after retest');
  }
  const retestRead = await request(
    'GET',
    `/stations/L01-ST01/elements?task_id=${taskPath}&version=2`,
    token,
  );
  expectStatus('retest revision is independently readable', retestRead, 200);
  if (retestRead.data?.elements?.length !== 4) {
    throw new Error(`expected 4 retest elements, got ${retestRead.data?.elements?.length}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
