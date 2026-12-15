/**
 * S1 task lifecycle/member API contract.
 *
 * Run only through isolated-run.cjs so all task writes stay in a disposable SQLite DB:
 *   node test/isolated-run.cjs task-lifecycle
 */
const API = process.env.BASE || 'http://127.0.0.1:3001/api';
const PASSWORD = '123456';
let passed = 0;
let failed = 0;

function check(name, condition, data) {
  if (condition) {
    passed += 1;
    console.log(`  OK   ${name}`);
  } else {
    failed += 1;
    console.log(`  X    ${name}${data === undefined ? '' : ` -> ${JSON.stringify(data).slice(0, 300)}`}`);
  }
}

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
  try { data = JSON.parse(text); } catch { /* non-json response */ }
  return { status: response.status, data };
}

async function main() {
  const login = await request('POST', '/auth/login', null, { username: 'admin', password: PASSWORD });
  check('admin 登录成功', login.status === 200 && typeof login.data?.accessToken === 'string', login);
  if (!login.data?.accessToken) throw new Error('admin login failed');
  const token = login.data.accessToken;

  const station = await request('GET', '/stations/L01-ST01', token);
  check('隔离夹具工位可读', station.status === 200 && typeof station.data?.line_id === 'string', station);
  if (station.status !== 200) throw new Error('fixture station missing');

  const created = await request('POST', '/tasks', token, {
    line_id: station.data.line_id,
    name: `S1 lifecycle ${Date.now()}`,
    no_project: true,
    station_ids: ['L01-ST01'],
  });
  check('新任务默认草稿且纳入工位', created.status === 201
    && created.data?.status === 'draft'
    && created.data?.stations?.some((item) => item.station_id === 'L01-ST01'), created);
  if (!created.data?.task_id) throw new Error('task create failed');
  const taskId = encodeURIComponent(created.data.task_id);

  const laterCreated = await request('POST', '/tasks', token, {
    line_id: station.data.line_id,
    name: `S1 later lifecycle ${Date.now()}`,
    no_project: true,
    station_ids: [],
  });
  check('创建较新的空草稿任务', laterCreated.status === 201 && laterCreated.data?.task_id, laterCreated);
  if (!laterCreated.data?.task_id) throw new Error('later task create failed');

  const myWorkbench = await request('GET', '/tasks/workbench?scope=owned&page=1&limit=20', token);
  check('我的工作台列出负责人任务和启动待办', myWorkbench.status === 200
    && myWorkbench.data?.items?.some((item) => item.task_id === created.data.task_id
      && item.todo_items?.some((todo) => todo.kind === 'start_task'
        && todo.href === `#/tasks/${taskId}`)), myWorkbench);
  check('工作台为任务返回最近活动时间', myWorkbench.status === 200
    && typeof myWorkbench.data?.items?.find((item) => item.task_id === laterCreated.data.task_id)?.last_activity_at === 'string',
  myWorkbench);
  const digestDefault = await request('GET', '/me/workbench/digest', token);
  check('每周邮件摘要默认关闭且账号邮箱配置可见', digestDefault.status === 200
    && digestDefault.data?.enabled === false
    && digestDefault.data?.email_configured === true, digestDefault);
  const digestOn = await request('PATCH', '/me/workbench/digest', token, { enabled: true });
  check('用户可主动订阅每周邮件摘要', digestOn.status === 200 && digestOn.data?.enabled === true, digestOn);
  const digestOff = await request('PATCH', '/me/workbench/digest', token, { enabled: false });
  check('用户可取消每周邮件摘要订阅', digestOff.status === 200 && digestOff.data?.enabled === false, digestOff);
  const viewerLogin = await request('POST', '/auth/login', null, { username: 'viewer1', password: PASSWORD });
  const viewerDigest = await request('GET', '/me/workbench/digest', viewerLogin.data?.accessToken);
  if (viewerDigest.data?.email_configured === false) {
    const enableWithoutEmail = await request('PATCH', '/me/workbench/digest', viewerLogin.data.accessToken, { enabled: true });
    check('未登记邮箱时拒绝订阅', enableWithoutEmail.status === 400, enableWithoutEmail);
  }

  const possibleMembers = [];
  for (const username of ['ie1', 'viewer1']) {
    const loginMember = await request('POST', '/auth/login', null, { username, password: PASSWORD });
    if (!loginMember.data?.accessToken) continue;
    const memberTaskList = await request('GET', '/tasks?scope=participating', loginMember.data.accessToken);
    if (memberTaskList.status !== 200) continue;
    const stationAccess = await request('GET', '/stations/L01-ST01', loginMember.data.accessToken);
    possibleMembers.push({ username, token: loginMember.data.accessToken, stationAccess });
  }
  const member = possibleMembers.find((candidate) => candidate.stationAccess.status === 403) ?? possibleMembers[0];
  check('隔离夹具包含可用于成员权限测试的用户', Boolean(member), possibleMembers.map((candidate) => ({
    username: candidate.username,
    stationStatus: candidate.stationAccess.status,
  })));
  if (!member) throw new Error('no eligible member fixture');

  const invited = await request('POST', `/tasks/${taskId}/members`, token, {
    user_id: member.username === 'ie1' ? 'u_ie1' : 'u_viewer1',
    member_role: 'viewer',
  });
  check('负责人可邀请同租户查看者', invited.status === 201 && invited.data?.member_role === 'viewer', invited);
  const participating = await request('GET', '/tasks?scope=participating', member.token);
  check('受邀用户只在参与任务范围看到任务', participating.status === 200
    && participating.data?.items?.some((item) => item.task_id === created.data.task_id), participating);
  const owned = await request('GET', '/tasks?scope=owned', member.token);
  check('参与者不被误列为创建者或负责人', owned.status === 200
    && !owned.data?.items?.some((item) => item.task_id === created.data.task_id), owned);
  const memberDetail = await request('GET', `/tasks/${taskId}`, member.token);
  check('查看者可读任务但不能操作任务', memberDetail.status === 200
    && memberDetail.data?.member_role === 'viewer'
    && memberDetail.data?.can_operate_task === false, memberDetail);
  const memberStart = await request('POST', `/tasks/${taskId}/start`, member.token, {});
  check('查看者不能启动任务', memberStart.status === 403, memberStart);
  const taskScopedStation = await request(
    'GET',
    `/stations/L01-ST01/elements?task_id=${encodeURIComponent(created.data.task_id)}`,
    member.token,
  );
  if (member.stationAccess.status === 403) {
    check('任务成员关系不绕过工位 ACL', taskScopedStation.status === 403, taskScopedStation);
    check('无工位 ACL 的任务详情不回显工位', memberDetail.data?.stations?.length === 0, memberDetail);
    const lineOptions = await request(
      'GET',
      `/stations/L01-ST01/compare/line-options?task_id=${encodeURIComponent(created.data.task_id)}`,
      member.token,
    );
    check('无工位 ACL 的成员不能读取产线对比范围', lineOptions.status === 403, lineOptions);
    const lineSummary = await request(
      'GET',
      `/lines/${encodeURIComponent(station.data.line_id)}/analysis?task_id=${encodeURIComponent(created.data.task_id)}`,
      member.token,
    );
    check('任务级聚合不泄漏无权工位',
      (lineSummary.status === 200 && Array.isArray(lineSummary.data?.rows) && lineSummary.data.rows.length === 0)
      || (lineSummary.status === 404 && String(lineSummary.data?.detail ?? '').includes('没有可见工位')),
      lineSummary);
  }
  const crossTenantInvite = await request('POST', `/tasks/${taskId}/members`, token, {
    user_id: 'u_other1',
    member_role: 'viewer',
  });
  check('不能邀请其他租户用户', crossTenantInvite.status === 404, crossTenantInvite);
  const otherLogin = await request('POST', '/auth/login', null, { username: 'other1', password: PASSWORD });
  const crossTenantRead = await request('GET', `/tasks/${taskId}`, otherLogin.data?.accessToken);
  check('跨租户任务读取返回 404', crossTenantRead.status === 404, crossTenantRead);

  const emptyDeleteTask = await request('POST', '/tasks', token, {
    line_id: station.data.line_id,
    name: `S1 empty delete ${Date.now()}`,
    no_project: true,
    station_ids: [],
  });
  check('创建无工位的空任务用于删除权限验证', emptyDeleteTask.status === 201
    && emptyDeleteTask.data?.stations?.length === 0, emptyDeleteTask);
  if (!emptyDeleteTask.data?.task_id) throw new Error('empty delete task create failed');
  const emptyDeleteTaskId = encodeURIComponent(emptyDeleteTask.data.task_id);
  const invitedForDelete = await request('POST', `/tasks/${emptyDeleteTaskId}/members`, token, {
    user_id: member.username === 'ie1' ? 'u_ie1' : 'u_viewer1',
    member_role: 'viewer',
  });
  check('为删除权限验证添加非建立者成员', invitedForDelete.status === 201, invitedForDelete);
  const deniedDelete = await request('DELETE', `/tasks/${emptyDeleteTaskId}`, member.token);
  check('非建立者成员不能删除空任务', deniedDelete.status === 403, deniedDelete);
  const deletedEmptyTask = await request('DELETE', `/tasks/${emptyDeleteTaskId}`, token);
  check('建立者可删除无业务数据任务', deletedEmptyTask.status === 200
    && deletedEmptyTask.data?.deleted === true, deletedEmptyTask);
  const deletedEmptyTaskRead = await request('GET', `/tasks/${emptyDeleteTaskId}`, token);
  check('删除后任务不再可读取', deletedEmptyTaskRead.status === 404, deletedEmptyTaskRead);
  const taskAfterDelete = await request('POST', '/tasks', token, {
    line_id: station.data.line_id,
    name: `S1 post-delete ${Date.now()}`,
    no_project: true,
    station_ids: [],
  });
  check('新任务不会重用已删除任务号', taskAfterDelete.status === 201
    && taskAfterDelete.data?.task_no !== emptyDeleteTask.data?.task_no, taskAfterDelete);

  const roleChanged = await request('PATCH', `/tasks/${taskId}/members/${member.username === 'ie1' ? 'u_ie1' : 'u_viewer1'}`, token, {
    member_role: 'operator',
  });
  check('负责人可调整参与者角色', roleChanged.status === 200 && roleChanged.data?.member_role === 'operator', roleChanged);
  // SQLite CURRENT_TIMESTAMP has second precision; separate the edit from task creation.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const afterEditWorkbench = await request('GET', '/tasks/workbench?scope=owned&page=1&limit=20', token);
  check('较早创建但最近编辑的任务排到新建任务之前', afterEditWorkbench.status === 200
    && afterEditWorkbench.data?.items?.[0]?.task_id === created.data.task_id, afterEditWorkbench);
  const operatorDetail = await request('GET', `/tasks/${taskId}`, member.token);
  check('参与者角色立即生效', operatorDetail.status === 200 && operatorDetail.data?.can_operate_task === true, operatorDetail);
  const memberCreateStation = await request('POST', '/stations', member.token, {
    station_id: 'L01-ST89',
    line_id: station.data.line_id,
    name: '非负责人不能向任务添加工位',
    task_id: created.data.task_id,
  });
  check('任务参与者不能添加任务工位', memberCreateStation.status === 403, memberCreateStation);
  const stationNotCreated = await request('GET', '/stations/L01-ST89', token);
  check('拒绝添加工位前不会留下孤立工位', stationNotCreated.status === 404, stationNotCreated);
  const memberWorkbench = await request('GET', '/tasks/workbench?scope=participating', member.token);
  check('参与任务出现在工作台参与列表', memberWorkbench.status === 200
    && memberWorkbench.data?.items?.some((item) => item.task_id === created.data.task_id), memberWorkbench);
  const removedMember = await request('DELETE', `/tasks/${taskId}/members/${member.username === 'ie1' ? 'u_ie1' : 'u_viewer1'}`, token);
  check('负责人可撤销成员访问', removedMember.status === 200 && removedMember.data?.status === 'removed', removedMember);
  const afterRevoke = await request('GET', `/tasks/${taskId}`, member.token);
  check('成员撤权后任务不可读', afterRevoke.status === 404, afterRevoke);

  const removed = await request('DELETE', `/tasks/${taskId}/stations/L01-ST01`, token);
  check('无任务数据成员可移除', removed.status === 200 && removed.data?.removed === true, removed);
  const noMemberStart = await request('POST', `/tasks/${taskId}/start`, token, {});
  check('没有活动工位不能开始', noMemberStart.status === 409, noMemberStart);

  const added = await request('POST', `/tasks/${taskId}/stations`, token, { station_ids: ['L01-ST01'] });
  check('草稿任务可重新纳入可见工位', added.status === 201 && Number(added.data?.added) === 1, added);
  const started = await request('POST', `/tasks/${taskId}/start`, token, {});
  check('草稿可开始并变为进行中', started.status === 201 && started.data?.status === 'active', started);
  const activeWorkbench = await request('GET', '/tasks/workbench?scope=owned&page=1&limit=20', token);
  check('进行中分解待办仍进入任务详情', activeWorkbench.status === 200
    && activeWorkbench.data?.items?.some((item) => item.task_id === created.data.task_id
      && item.todo_items?.some((todo) => todo.kind === 'decompose'
        && todo.href === `#/tasks/${taskId}`)), activeWorkbench);
  const emptyLineAnalysis = await request(
    'GET',
    `/lines/${encodeURIComponent(station.data.line_id)}/analysis?task_id=${encodeURIComponent(created.data.task_id)}`,
    token,
  );
  check(
    '未分解任务产线分析空态可读',
    emptyLineAnalysis.status === 200
      && emptyLineAnalysis.data?.station_count === 0
      && Array.isArray(emptyLineAnalysis.data?.rows)
      && emptyLineAnalysis.data.rows.length === 0,
    emptyLineAnalysis,
  );
  const startAgain = await request('POST', `/tasks/${taskId}/start`, token, {});
  check('非法重复开始被拒绝', startAgain.status === 409, startAgain);
  const baselineSelection = await request(
    'POST',
    `/tasks/${taskId}/stations/L01-ST01/analysis-version`,
    token,
    { bol_version: 1, element_source: 'manual' },
  );
  check('任务启动后不可更换工位分析基线', baselineSelection.status === 409, baselineSelection);

  const sourceElements = [
    { seq: 1, start_ms: 1200, dur_s: 2, hand: 'R', type: '持住', desc: '手持住扶壳体', va_class: 'NVA', rating: 1, allowance: 0.15 },
    { seq: 2, start_ms: 3200, dur_s: 2.8, hand: 'R', type: '移物', desc: '取前壳', va_class: 'VA', rating: 1, allowance: 0.15 },
    { seq: 3, start_ms: 6000, dur_s: 2.5, hand: 'R', type: '寻找', desc: '目视寻找料件', va_class: 'RNVA', rating: 1, allowance: 0.15 },
    { seq: 4, start_ms: 8500, dur_s: 2, hand: 'L', type: '可避免延迟', desc: '等上件', va_class: 'NVA', rating: 1, allowance: 0.15, wait_mode: 'must_attend' },
  ];
  const manualVideoWrite = await request('POST', '/stations/L01-ST01/elements/submit', token, {
    task_id: created.data.task_id, cycle_count: 15, cv: 0.05, elements: sourceElements,
  });
  const manualVideoRead = await request(
    'GET',
    `/stations/L01-ST01/elements?task_id=${encodeURIComponent(created.data.task_id)}`,
    token,
  );
  check('省略 video_id 时仍使用 manual 默认值',
    manualVideoWrite.status === 201 && manualVideoRead.data?.elements?.length === 4
      && manualVideoRead.data.elements.every((element) => element.video_id === 'manual'),
    { write: manualVideoWrite, videoIds: manualVideoRead.data?.elements?.map((element) => element.video_id) });

  const retest = await request(
    'POST',
    `/stations/L01-ST01/retest?task_id=${encodeURIComponent(created.data.task_id)}`,
    token,
    {},
  );
  check('已提交基线可开始独立复测修订', retest.status === 201 && Number(retest.data?.version) === 2, retest);

  const aiVideoWrite = await request('POST', '/stations/L01-ST01/elements/submit', token, {
    task_id: created.data.task_id,
    bol_version: 2,
    cycle_count: 15,
    cv: 0.05,
    video_id: null,
    elements: sourceElements.map((element) => ({ ...element, source: 'ai_assisted' })),
  });
  const aiVideoRead = await request(
    'GET',
    `/stations/L01-ST01/elements?task_id=${encodeURIComponent(created.data.task_id)}&version=2`,
    token,
  );
  check('显式 NULL video_id 保留为空且不破坏真实 start_ms',
    aiVideoWrite.status === 201 && aiVideoRead.data?.elements?.length === 4
      && aiVideoRead.data.elements.every((element) => element.video_id === null && element.source === 'ai_assisted')
      && aiVideoRead.data.elements.map((element) => element.start_ms).join(',') === '1200,3200,6000,8500',
    { write: aiVideoWrite, elements: aiVideoRead.data?.elements?.map((element) => ({
      start_ms: element.start_ms, video_id: element.video_id, source: element.source,
    })) });
  const retestOverwrite = await request('POST', '/stations/L01-ST01/elements/submit', token, {
    task_id: created.data.task_id, bol_version: 2, cycle_count: 15, cv: 0.05, elements: sourceElements.slice(0, 2),
  });
  check('已提交复测修订不能重复覆盖', retestOverwrite.status === 409, retestOverwrite);
  const sealedBaselineRead = await request(
    'GET',
    `/stations/L01-ST01/elements?task_id=${encodeURIComponent(created.data.task_id)}&version=1`,
    token,
  );
  check('创建复测版本后基线数据仍完整且未被改写',
    sealedBaselineRead.status === 200
      && sealedBaselineRead.data?.elements?.length === 4
      && sealedBaselineRead.data.elements.every((element) => element.source === 'manual'),
    sealedBaselineRead);
  const deleteTaskWithData = await request('DELETE', `/tasks/${taskId}`, token);
  check('已有分解数据的任务拒绝删除', deleteTaskWithData.status === 409, deleteTaskWithData);
  const taskAfterDeleteDenied = await request('GET', `/tasks/${taskId}`, token);
  check('拒绝删除后任务及其数据仍保留', taskAfterDeleteDenied.status === 200
    && taskAfterDeleteDenied.data?.task_id === created.data.task_id, taskAfterDeleteDenied);

  const completed = await request('POST', `/tasks/${taskId}/complete`, token, {});
  check('无未处理 Case 的进行中任务可完成', completed.status === 201 && completed.data?.status === 'closed', completed);
  const writeClosed = await request('POST', '/stations/L01-ST01/elements/submit', token, {
    task_id: created.data.task_id,
    cycle_count: 15,
    cv: 0,
    elements: [],
  });
  check('已完成任务要素写入被拒绝', writeClosed.status === 409, writeClosed);
  const archived = await request('POST', `/tasks/${taskId}/archive`, token, {});
  check('已完成可归档', archived.status === 201 && archived.data?.status === 'archived', archived);
  const archiveAgain = await request('POST', `/tasks/${taskId}/archive`, token, {});
  check('非法重复归档被拒绝', archiveAgain.status === 409, archiveAgain);

  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
