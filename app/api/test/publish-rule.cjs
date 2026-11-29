/**
 * 通用规则发布脚本（走正式 API，不直接改 DB）。
 *
 * 用法：
 *   cd app/api && node test/publish-rule.cjs <rule_code>
 *   例：node test/publish-rule.cjs va_rules
 *
 * 账号可用环境变量覆盖（默认种子账号）：
 *   PUBLISH_USER=xxx PUBLISH_PASS=yyy node test/publish-rule.cjs va_rules
 *
 * 幂等：当前生效版本与文件 rv 相同则跳过。
 */
delete process.env.HTTP_PROXY;
delete process.env.HTTPS_PROXY;
delete process.env.http_proxy;
delete process.env.https_proxy;
process.env.NO_PROXY = '127.0.0.1,localhost';

const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.BATCH_EXPORT_BASE || 'http://127.0.0.1:3001';
const USER = process.env.PUBLISH_USER || 'admin';
const PASS = process.env.PUBLISH_PASS || '123456';

const code = process.argv[2];
if (!code) {
  console.error('用法: node test/publish-rule.cjs <rule_code>');
  process.exit(1);
}
const FILE = path.resolve(__dirname, '..', '..', 'config', 'rules', `${code}.json`);
if (!fs.existsSync(FILE)) {
  console.error(`规则文件不存在: ${FILE}`);
  process.exit(1);
}

async function call(method, p, { token, body } = {}) {
  const res = await fetch(BASE + p, {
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
  return { status: res.status, data };
}

(async () => {
  const content = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const login = await call('POST', '/api/auth/login', { body: { username: USER, password: PASS } });
  if (login.status !== 200 || !login.data?.accessToken) {
    console.error(`登录失败（${login.status}）：请确认账号或用 PUBLISH_USER/PUBLISH_PASS 覆盖`);
    process.exit(1);
  }
  const token = login.data.accessToken;

  const snap = await call('GET', '/api/rules', { token });
  const current = snap.data?.[code]?.version;
  if (current === content.rv) {
    console.log(`跳过：${code} 生效版本已是 ${content.rv}`);
    process.exit(0);
  }

  const pub = await call('POST', `/api/rules/${code}/publish`, { token, body: { content, operator: USER } });
  if (pub.status !== 200 && pub.status !== 201) {
    console.error(`发布失败（${pub.status}）:`, JSON.stringify(pub.data).slice(0, 300));
    process.exit(1);
  }
  console.log(`已发布 ${code}: ${current ?? '(无)'} → ${pub.data?.version ?? content.rv}${pub.data?.bumped ? '（版本号撞车已自动顺延）' : ''}`);
})().catch((e) => {
  console.error('发布异常:', e.message);
  process.exit(1);
});