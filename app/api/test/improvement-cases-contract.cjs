/**
 * 改善闭环 Case 契约测试（阶段 1 · API 层）。
 *
 * 覆盖：
 *  - 规则候选 → Case（from-rule）
 *  - 5W1H 草稿禁止采纳（FIVE_W_DRAFT）→ 人工补全 → 采纳 → 写 t_improvement
 *  - 实施回填 actual_save_s → effect_gap/ratio；效果验证
 *  - 幂等：重复 from-rule 不重复建 Case
 *  - mixed 来源线拒绝；无权限角色 403
 *  - 拒绝原因汇总接口可用
 *
 * 运行：node test/isolated-run.cjs improvement-cases
 */
const API = process.env.BASE || 'http://127.0.0.1:3001/api';
const PASS_PWD = '123456';
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

let pass = 0;
let fail = 0;

function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log(`  OK   ${name}`); }
  else {
    fail += 1;
    console.log(`  X    ${name}${detail !== undefined ? `  -> ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
  }
}

async function call(method, path, { token, body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, data, text };
}

async function login(username) {
  return call('POST', '/auth/login', { body: { username, password: PASS_PWD } });
}

function insertAiSuggestion(taskId, {
  riskFlags = null,
  measure = '治具夹持替代人工持续扶住壳体',
  batchTaskId = taskId,
  elementId = null,
} = {}) {
  if (process.env.ISOLATED_HARNESS !== '1' || process.env.DB_TYPE !== 'sqlite' || !process.env.DB_PATH) {
    throw new Error('AI 建议 Case 契约夹具只允许在隔离 SQLite 环境中写入');
  }
  const db = new DatabaseSync(process.env.DB_PATH);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const taskStation = db.prepare(
      'SELECT bol_version FROM t_task_station WHERE task_id = ? AND station_id = ?',
    ).get(taskId, 'L01-ST01');
    if (!taskStation) throw new Error('未找到契约任务的工位快照');
    const element = db.prepare(
      'SELECT element_id FROM t_element WHERE task_id = ? AND station_id = ? AND bol_version = ? AND seq = 3',
    ).get(taskId, 'L01-ST01', taskStation.bol_version);
    if (!element) throw new Error('未找到契约任务的持住要素');

    const station = db.prepare('SELECT tenant_id FROM t_station WHERE station_id = ?').get('L01-ST01');
    const batchId = randomUUID();
    const suggestionId = randomUUID();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO t_ai_suggestion_batch (
        batch_id, task_id, tenant_id, station_id, version, user_id, element_source,
        is_unlimited, status, input_hash, attempt, suggestion_count, tokens_used,
        model, prompt_version, created_at, completed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'manual', 0, 'done', ?, 1, 1, 0, 'contract-test', 'WV-TEST', ?, ?, ?)
    `).run(
      batchId, batchTaskId, station.tenant_id, 'L01-ST01', taskStation.bol_version,
      'u_admin', `case-adoption-${batchId}`, now, now, now,
    );
    db.prepare(`
      INSERT INTO t_ai_suggestion (
        suggestion_id, batch_id, tenant_id, station_id, version, element_ids, waste_type,
        method, action_class, measure, eliminate_basis, est_save_s, priority, tier,
        difficulty, verif, risk_flags, status, validation_trace, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, '持住', 'E', '自动化', ?, '双手装配无需人工持续扶住壳体',
        2.5, 50, 'P2', 1, 2, ?, '待审', '[]', ?)
    `).run(
      suggestionId, batchId, station.tenant_id, 'L01-ST01', taskStation.bol_version,
      elementId ?? element.element_id, measure, riskFlags, now,
    );
    return suggestionId;
  } finally {
    db.close();
  }
}

function dbQuery(sql, ...params) {
  if (process.env.ISOLATED_HARNESS !== '1' || process.env.DB_TYPE !== 'sqlite' || !process.env.DB_PATH) {
    throw new Error('AI 建议 Case 契约查询只允许在隔离 SQLite 环境中执行');
  }
  const db = new DatabaseSync(process.env.DB_PATH);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

function insertRetestVersion(taskId, elementId, stdTime) {
  if (process.env.ISOLATED_HARNESS !== '1' || process.env.DB_TYPE !== 'sqlite' || !process.env.DB_PATH) {
    throw new Error('复测版本夹具只允许在隔离 SQLite 环境中写入');
  }
  const db = new DatabaseSync(process.env.DB_PATH);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const source = db.prepare(
      'SELECT tenant_id, station_id, seq, hand, type, [desc], va_class, rating, allowance FROM t_element WHERE element_id = ?',
    ).get(elementId);
    if (!source) throw new Error(`未找到 Case 前版要素 ${elementId}`);
    const afterElementId = `${taskId}-L01-ST01-V2-3`;
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO t_element (
        element_id, tenant_id, task_id, station_id, seq, start_ms, dur_s, hand, type, [desc],
        va_class, outlier_flag, source, rating, allowance, std_time, bol_version, activity_kind,
        frequency_qty, frequency_unit, created_at
      ) VALUES (?, ?, ?, ?, ?, 6000, ?, ?, ?, ?, ?, 0, 'manual', ?, ?, ?, 2, 'cycle', 1, 'piece', ?)
    `).run(
      afterElementId, source.tenant_id, taskId, source.station_id, source.seq, stdTime,
      source.hand, source.type, '磁吸治具扶住壳体', source.va_class,
      source.rating, source.allowance, stdTime, now,
    );
    return afterElementId;
  } finally {
    db.close();
  }
}

async function main() {
  const admin = await login('admin');
  ok('admin 登录', admin.status === 200 && typeof admin.data?.accessToken === 'string', admin);
  const token = admin.data?.accessToken;
  if (!token) throw new Error('no admin token');

  const station = await call('GET', '/stations/L01-ST01', { token });
  ok('种子工位可读', station.status === 200, station);

  const task = await call('POST', '/tasks', {
    token,
    body: {
      line_id: station.data.line_id,
      name: `Case 契约任务 ${Date.now()}`,
      no_project: true,
      station_ids: ['L01-ST01'],
    },
  });
  ok('创建 Case 契约任务', task.status === 201 && task.data?.task_id, task);
  const taskId = task.data?.task_id;
  if (!taskId) throw new Error('task create failed');
  const started = await call('POST', `/tasks/${encodeURIComponent(taskId)}/start`, { token, body: {} });
  ok('启动 Case 契约任务', started.status === 201 && started.data?.status === 'active', started);
  const submitted = await call('POST', '/stations/L01-ST01/elements/submit', {
    token,
    body: {
      task_id: taskId,
      cycle_count: 15,
      cv: 0.05,
      elements: [
        { seq: 1, start_ms: 0, dur_s: 3.2, hand: 'R', type: '移物', desc: '取前壳', va_class: 'VA', rating: 1, allowance: 0.15, outlier_flag: 0 },
        { seq: 2, start_ms: 3200, dur_s: 2.8, hand: 'R', type: '装配', desc: '装前壳到位', va_class: 'VA', rating: 1, allowance: 0.15, outlier_flag: 0 },
        { seq: 3, start_ms: 6000, dur_s: 2.5, hand: 'L', type: '持住', desc: '扶住壳体', va_class: 'NVA', rating: 1, allowance: 0.15, outlier_flag: 0 },
      ],
    },
  });
  ok('写入任务锁定版本要素', submitted.status === 201, submitted);

  const scenarioOptions = await call('GET', `/stations/L01-ST01/compare/line-options?task_id=${encodeURIComponent(taskId)}`, { token });
  ok('产线场景选项可读', scenarioOptions.status === 200 && scenarioOptions.data?.stations?.length === 1, scenarioOptions);
  const scenarioRequest = {
    source: scenarioOptions.data.source,
    selections: scenarioOptions.data.stations.map((station) => ({
      station_id: station.station_id,
      after_version: station.baseline_version,
    })),
  };
  const scenarioFirst = await call('POST', `/stations/L01-ST01/compare/line-scenario?task_id=${encodeURIComponent(taskId)}`, {
    token,
    body: scenarioRequest,
  });
  const scenarioSecond = await call('POST', `/stations/L01-ST01/compare/line-scenario?task_id=${encodeURIComponent(taskId)}`, {
    token,
    body: scenarioRequest,
  });
  ok('相同产线场景复进入复用缓存结果',
    scenarioFirst.status === 201
      && scenarioSecond.status === 201
      && scenarioFirst.data?.generated_at === scenarioSecond.data?.generated_at, {
      first: scenarioFirst.data?.generated_at,
      second: scenarioSecond.data?.generated_at,
    });

  const taskQuery = `task_id=${encodeURIComponent(taskId)}`;
  const suggestionId = insertAiSuggestion(taskId);
  const adopted = await call('POST', `/ai-suggestions/${suggestionId}/adopt?${taskQuery}`, { token, body: {} });
  ok('AI 建议送入闭环 → 200 且返回 Case', adopted.status === 200 && !!adopted.data?.case_id, adopted);
  const aiCases = await call('GET', `/stations/L01-ST01/cases?${taskQuery}&element_source=manual&producer=ai_suggest&status=pending`, { token });
  const adoptedCase = (aiCases.data?.items ?? []).find((item) => item.source_ref === suggestionId);
  ok('AI 建议生成待审 Case，尚未生成执行任务',
    aiCases.status === 200 && adoptedCase?.case_id === adopted.data?.case_id
      && adoptedCase?.status === 'pending' && !adoptedCase?.imp_id, adoptedCase);
  const defaultCases = await call('GET', '/stations/L01-ST01/cases', { token });
  ok('默认闭环清单直接显示已送入的 AI Case，无需二次导入',
    defaultCases.status === 200
      && (defaultCases.data?.items ?? []).some((item) => item.case_id === adopted.data?.case_id), defaultCases);
  const adoptedAgain = await call('POST', `/ai-suggestions/${suggestionId}/adopt?${taskQuery}`, { token, body: {} });
  ok('重复送入闭环幂等返回同一 Case',
    adoptedAgain.status === 200 && adoptedAgain.data?.case_id === adopted.data?.case_id
      && adoptedAgain.data?.idempotent === true, adoptedAgain);

  const unscopedSuggestionId = insertAiSuggestion(taskId, { batchTaskId: null });
  const unscopedAdopted = await call(
    'POST', `/ai-suggestions/${unscopedSuggestionId}/adopt?${taskQuery}`, { token, body: {} },
  );
  ok('无任务归属的历史建议可在显式任务中按原要素引用采纳',
    unscopedAdopted.status === 200 && !!unscopedAdopted.data?.case_id, unscopedAdopted);

  const staleSuggestionId = insertAiSuggestion(taskId, { elementId: 'stale-element-id' });
  const staleAdopted = await call(
    'POST', `/ai-suggestions/${staleSuggestionId}/adopt?${taskQuery}`, { token, body: {} },
  );
  const staleCases = dbQuery(
    'SELECT case_id FROM t_improvement_case WHERE source_ref = ? AND producer = ?',
    staleSuggestionId,
    'ai_suggest',
  );
  ok('当前版本不含引用要素时给出明确冲突且不创建 Case',
    staleAdopted.status === 409
      && String(staleAdopted.data?.detail ?? staleAdopted.data?.message ?? '').includes('不在当前任务选定的')
      && staleCases.length === 0, staleAdopted);

  const redlineSuggestionId = insertAiSuggestion(taskId, {
    riskFlags: 'needs_quality_redline',
    measure: '若确认不影响质量则取消检验',
  });
  const redline = await call('POST', `/ai-suggestions/${redlineSuggestionId}/adopt?${taskQuery}`, { token, body: {} });
  ok('红线未确认的单条建议拒绝送入闭环',
    redline.status === 422 && redline.data?.code === 'REDLINE_CONFIRM_REQUIRED', redline);
  const bulk = await call('POST', `/stations/L01-ST01/cases/promote?${taskQuery}`, {
    token, body: { producer: 'ai_suggest', element_source: 'manual' },
  });
  ok('批量提升跳过未确认红线建议',
    bulk.status === 200 && bulk.data?.created === 0 && bulk.data?.awaiting_confirmation === 1, bulk);
  const redlineConfirmed = await call('POST', `/ai-suggestions/${redlineSuggestionId}/adopt?${taskQuery}`, {
    token, body: { confirmations: { quality: { name: '品质确认人', date: '2026-11-27' } } },
  });
  const redlineCases = await call('GET', `/stations/L01-ST01/cases?${taskQuery}&element_source=manual&producer=ai_suggest&status=pending`, { token });
  const redlineCase = (redlineCases.data?.items ?? []).find((item) => item.source_ref === redlineSuggestionId);
  ok('完成品质确认后生成待审核 Case 并保留确认记录',
    redlineConfirmed.status === 200 && !!redlineConfirmed.data?.case_id
      && redlineCase?.measure?.includes('[品质确认:品质确认人 2026-11-27]'), redlineCase);

  const gen = await call('POST', `/stations/L01-ST01/cases/from-rule?source=manual&${taskQuery}`, { token });
  ok('规则候选 → Case 200', gen.status === 200, gen);
  ok('至少创建 1 条 Case', Number(gen.data?.created) >= 1, gen.data);
  ok('返回 items', Array.isArray(gen.data?.items) && gen.data.items.length >= 1, gen.data?.items?.length);

  const list = await call('GET', `/stations/L01-ST01/cases?${taskQuery}&element_source=manual&status=pending`, { token });
  ok('Case 列表可读', list.status === 200 && list.data?.items?.length >= 1, list);
  const first = list.data.items[0];
  ok('5W1H 为草稿', first?.five_w?._draft === true, first?.five_w);
  const workbench = await call('GET', '/tasks/workbench?scope=owned', { token });
  const workbenchTask = workbench.data?.items?.find((item) => item.task_id === taskId);
  ok('工作台汇总仅展示可访问任务的待审项', workbench.status === 200
    && workbenchTask?.pending_case_count >= 1
    && workbenchTask?.todo_items?.some((todo) => todo.kind === 'review_cases'
      && todo.href === `#/tasks/${encodeURIComponent(taskId)}`), workbenchTask);

  const rejectDraft = await call('POST', `/improvement-cases/${first.case_id}/review`, {
    token, body: { decision: 'accepted' },
  });
  ok('草稿 5W1H 禁止采纳（422 FIVE_W_DRAFT）',
    rejectDraft.status === 422 && rejectDraft.data?.code === 'FIVE_W_DRAFT', rejectDraft);

  const edit = await call('PATCH', `/improvement-cases/${first.case_id}`, {
    token,
    body: {
      five_w: {
        what: '持住壳体导致左手等待，占 CT 较高',
        why: '壳体无自锁结构，必须持续手扶防止位移',
        where: 'L01 上壳装配工位',
        when: '每循环装配前',
        who: '左手',
        how: '右手装配时左手持续施力扶住壳体',
        how_much: '约 2.5s',
        _draft: false,
      },
      measure: '治具代手持住（夹持/磁吸/真空）',
      ecrs: 'E',
      motion_economy: ['ME7'],
      difficulty: 2,
    },
  });
  ok('人工补全 5W1H 保存', edit.status === 200 && edit.data?.five_w?._draft === false, edit);

  const accept = await call('POST', `/improvement-cases/${first.case_id}/review`, {
    token, body: { decision: 'accepted' },
  });
  ok('采纳成功', accept.status === 200 && accept.data?.status === 'accepted', accept);
  ok('采纳生成执行任务 imp_id', typeof accept.data?.imp_id === 'string' && accept.data.imp_id.length > 0, accept.data?.imp_id);
  const acceptedImprovement = dbQuery(
    'SELECT owner FROM t_improvement WHERE case_id = ?',
    first.case_id,
  )[0];
  ok('采纳生成的改善任务默认责任人为当前用户',
    acceptedImprovement?.owner === 'admin', acceptedImprovement);
  const missingManualActuals = await call('POST', `/improvement-cases/${first.case_id}/verify`, {
    token,
    body: {},
  });
  ok('未回填实施实绩时不能人工确认效果',
    missingManualActuals.status === 409
      && String(missingManualActuals.data?.detail ?? missingManualActuals.data?.message ?? '').includes('实际措施'),
    missingManualActuals);

  const actuals = await call('PATCH', `/improvement-cases/${first.case_id}/actuals`, {
    token,
    body: {
      owner: 'IE-TEST',
      actual_measure: '增加磁吸治具',
      actual_completed_at: new Date().toISOString().slice(0, 10),
      actual_save_s: 1.5,
    },
  });
  ok('实施回填 actual_save_s', actuals.status === 200 && actuals.data?.actual_save_s === 1.5, actuals);
  ok('效果差与达成率已计算', typeof actuals.data?.effect_gap === 'number' && typeof actuals.data?.effect_ratio === 'number', actuals.data);
  const taskImprovements = await call('GET', `/improvements?task_id=${encodeURIComponent(taskId)}`, { token });
  const trackedImprovement = (taskImprovements.data?.improvements ?? []).find((item) => item.case_id === first.case_id);
  ok('任务改善清单包含关联 Case 的实际措施与节省',
    taskImprovements.status === 200
      && trackedImprovement?.actual_measure === '增加磁吸治具'
      && trackedImprovement?.actual_save_s === 1.5, trackedImprovement);

  const manualVerify = await call('POST', `/improvement-cases/${first.case_id}/verify`, { token, body: {} });
  const afterManualImprovement = dbQuery(
    'SELECT status, after_ct FROM t_improvement WHERE case_id = ?',
    first.case_id,
  )[0];
  ok('人工确认已回填实绩但不写入 Case/工位 after_ct',
    manualVerify.status === 200
      && manualVerify.data?.after_ct === null
      && typeof manualVerify.data?.verified_at === 'string', manualVerify);
  ok('人工确认不会把改善任务推进为“已验证”',
    afterManualImprovement?.status === '已完成' && afterManualImprovement?.after_ct == null,
    afterManualImprovement);
  const unchangedActuals = await call('PATCH', `/improvement-cases/${first.case_id}/actuals`, {
    token,
    body: {
      actual_measure: actuals.data.actual_measure,
      actual_completed_at: actuals.data.actual_completed_at.slice(0, 10),
      actual_save_s: actuals.data.actual_save_s,
    },
  });
  ok('重复保存未变化的实绩不会清除人工确认',
    unchangedActuals.status === 200 && typeof unchangedActuals.data?.verified_at === 'string',
    unchangedActuals);
  const changedActuals = await call('PATCH', `/improvement-cases/${first.case_id}/actuals`, {
    token,
    body: { actual_measure: '增加磁吸定位治具并确认定位效果' },
  });
  ok('修改人工实绩后会撤销过期的人工确认',
    changedActuals.status === 200 && changedActuals.data?.verified_at === null,
    changedActuals);
  const reconfirm = await call('POST', `/improvement-cases/${first.case_id}/verify`, { token, body: {} });
  ok('更新实绩后可重新人工确认且不写入 CT',
    reconfirm.status === 200
      && reconfirm.data?.after_ct === null
      && typeof reconfirm.data?.verified_at === 'string', reconfirm);
  const manualCtRejected = await call('POST', `/improvement-cases/${first.case_id}/verify`, {
    token,
    body: { after_ct: 999 },
  });
  ok('人工确认接口拒绝手工伪填复测 CT',
    manualCtRejected.status === 400
      && String(manualCtRejected.data?.detail ?? manualCtRejected.data?.message ?? '').includes('改善对比'),
    manualCtRejected);

  const beforeElementId = first.element_ids[0];
  const afterElementId = insertRetestVersion(taskId, beforeElementId, 1.8);
  const incompleteMapping = await call('PATCH', `/improvement-cases/${first.case_id}/attribution`, {
    token,
    body: {
      after_bol_version: 2,
      mappings: [{
        before_element_ids: [],
        after_element_ids: [afterElementId],
        change_type: 'added',
        reason: '测试未覆盖前版要素',
      }],
    },
  });
  ok('人工映射必须覆盖 Case 的全部前版要素',
    incompleteMapping.status === 400 && String(incompleteMapping.data?.detail ?? incompleteMapping.data?.message ?? '').includes('尚未处理'), incompleteMapping);

  const duplicateMapping = await call('PATCH', `/improvement-cases/${first.case_id}/attribution`, {
    token,
    body: {
      after_bol_version: 2,
      mappings: [
        { before_element_ids: [beforeElementId], after_element_ids: [afterElementId], change_type: 'modified', reason: '' },
        { before_element_ids: [beforeElementId], after_element_ids: [], change_type: 'removed', reason: '重复前版要素' },
      ],
    },
  });
  ok('人工映射禁止重复归因同一前版要素',
    duplicateMapping.status === 400 && String(duplicateMapping.data?.detail ?? duplicateMapping.data?.message ?? '').includes('重复归因'), duplicateMapping);

  const attribution = await call('PATCH', `/improvement-cases/${first.case_id}/attribution`, {
    token,
    body: {
      after_bol_version: 2,
      mappings: [{
        before_element_ids: [beforeElementId],
        after_element_ids: [afterElementId],
        change_type: 'modified',
        reason: '磁吸治具替代人工持续扶住',
      }],
    },
  });
  ok('人工映射保存复测版本和确认快照',
    attribution.status === 200
      && attribution.data?.after_bol_version === 2
      && attribution.data?.element_mappings?.[0]?.change_type === 'modified'
      && typeof attribution.data?.attribution_confirmed_at === 'string', attribution);

  const verify = await call('POST', `/improvement-cases/${first.case_id}/verify-comparison`, { token, body: {} });
  ok('对比验证按后版映射要素标准工时回写 Case after_ct',
    verify.status === 200
      && verify.data?.after_ct === 1.8
      && verify.data?.actual_save_s === 1.5
      && typeof verify.data?.verified_at === 'string', verify);
  ok('对比验证不改写措施实际节省',
    verify.data?.actual_save_s === 1.5 && verify.data?.effect_gap === -1, verify);
  const afterRetestImprovement = dbQuery(
    'SELECT status, after_ct FROM t_improvement WHERE case_id = ?',
    first.case_id,
  )[0];
  ok('仅复测验证将改善任务标记为“已验证”并回写 CT',
    afterRetestImprovement?.status === '已验证'
      && Number(afterRetestImprovement.after_ct) === 1.8, afterRetestImprovement);

  const idem = await call('POST', `/stations/L01-ST01/cases/from-rule?source=manual&${taskQuery}`, { token });
  ok('重复提升幂等（created=0, skipped>0）',
    idem.status === 200 && Number(idem.data?.created) === 0 && Number(idem.data?.skipped) >= 1, idem.data);

  const mixed = await call('POST', `/stations/L01-ST01/cases/from-rule?source=mixed&${taskQuery}`, { token });
  ok('mixed 来源线拒绝 400', mixed.status === 400, mixed);

  const promote = await call('POST', `/stations/L01-ST01/cases/promote?${taskQuery}`, {
    token, body: { producer: 'ai_suggest', element_source: 'manual' },
  });
  ok('无 AI 建议时提升为空但不报错', promote.status === 200 && Number(promote.data?.created) === 0, promote);

  const summary = await call('GET', `/improvement-cases/reject-summary?station_id=L01-ST01&${taskQuery}`, { token });
  ok('拒绝原因汇总可读', summary.status === 200 && typeof summary.data?.total === 'number', summary);

  const viewer = await login('viewer1');
  const forbidden = await call('POST', `/stations/L01-ST01/cases/from-rule?source=manual&${taskQuery}`, {
    token: viewer.data?.accessToken,
  });
  ok('无 suggestion:generate 角色 403', forbidden.status === 403, forbidden);

  const deleteStation = await call('DELETE', '/stations/L01-ST01', { token });
  ok('管理员可删除示例工位并清理任务关联',
    deleteStation.status === 200
      && deleteStation.data?.cascaded?.taskAssociations >= 1
      && deleteStation.data?.cascaded?.elements >= 1, deleteStation);
  ok('删除工位后任务关联和要素已清理',
    dbQuery('SELECT COUNT(*) AS count FROM t_task_station WHERE station_id = ?', 'L01-ST01')[0]?.count === 0
      && dbQuery('SELECT COUNT(*) AS count FROM t_element WHERE station_id = ?', 'L01-ST01')[0]?.count === 0,
    dbQuery('SELECT COUNT(*) AS count FROM t_task_station WHERE station_id = ?', 'L01-ST01'));
}

main()
  .then(() => {
    console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
    process.exit(fail === 0 ? 0 : 1);
  })
  .catch((e) => {
    console.error(e);
    console.log(`\n结果：${pass} 通过 / ${fail + 1} 失败`);
    process.exit(1);
  });