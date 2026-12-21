/**
 * E 批迁移校验（不连数据库）：静态 dry-run + SQL ↔ migrate.ts ↔ 实体逐项对齐。
 *
 *   node scripts/ops/check-line-balance-route-graph-migration.cjs
 *   npm run ops:line-balance-route-graph-check
 *
 * 校验对象：
 *   deploy/sql/manual/2026-12-20-line-balance-route-graph.sql
 *   app/api/scripts/migrate.ts（DDL / MIGRATIONS / INDEXES）
 *   app/api/src/entities/line-balance-{route-node,route-edge,station-capacity}.entity.ts
 *   app/api/src/entities/line-balance-plan-item.entity.ts（route_node_id）
 *
 * 校验内容：
 *   1) UP / DOWN 成对：每个新建表、新列、新索引都能在 DOWN 中回滚；
 *   2) 幂等守卫：CREATE TABLE 必须有 IF OBJECT_ID 判空，ADD 列必须有 IF COL_LENGTH，
 *      建索引必须有 sys.indexes 的 IF NOT EXISTS；
 *   3) 硬性禁止项：建库/删库、USE 其他库、链接服务器、OPENROWSET/OPENQUERY、跨库三段式引用；
 *   4) 中文常量必须带 N 前缀（db-scope-check 同规则）；
 *   5) 白名单状态：三张新表必须已登记 CLAUDE.md 与 db-scope-check；
 *   6) 三方对齐：表名、列名/顺序、类型、空值、主键、默认值、索引名与索引列，
 *      SQL 与 migrate.ts 必须完全一致，实体逐列一致（实体延迟列除外）。
 *
 * 退出码：0 = 通过；1 = 存在问题。纯解析校验，不执行 SQL、不读 .env、不建立数据库连接。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const SQL_FILE = path.join(ROOT, 'deploy', 'sql', 'manual', '2026-12-20-line-balance-route-graph.sql');
const MIGRATE_FILE = path.join(ROOT, 'app', 'api', 'scripts', 'migrate.ts');
const ENTITY_DIR = path.join(ROOT, 'app', 'api', 'src', 'entities');
const TARGET_TABLES = [
  't_line_balance_route_node',
  't_line_balance_route_edge',
  't_line_balance_station_capacity',
];
const ENTITY_FILES = {
  t_line_balance_route_node: 'line-balance-route-node.entity.ts',
  t_line_balance_route_edge: 'line-balance-route-edge.entity.ts',
  t_line_balance_station_capacity: 'line-balance-station-capacity.entity.ts',
};
const PLAN_ITEM_ENTITY = 'line-balance-plan-item.entity.ts';
const PLAN_ITEM_COLUMN = 'route_node_id';
const CLAUDE_MD = path.join(ROOT, 'CLAUDE.md');
const SCOPE_CHECK = path.join(ROOT, 'app', 'api', 'scripts', 'db-scope-check.cjs');

const problems = [];
const notes = [];
const fail = (msg) => problems.push(msg);
const read = (file) => fs.readFileSync(file, 'utf8');
const uniq = (rows) => [...new Set(rows)];

const text = read(SQL_FILE);
const upIndex = text.indexOf('-- >>> UP');
const downIndex = text.indexOf('-- >>> DOWN');
if (upIndex < 0 || downIndex < 0 || downIndex < upIndex) fail('缺少 -- >>> UP / -- >>> DOWN 分段标记');
const up = text.slice(upIndex, downIndex < 0 ? undefined : downIndex);
const down = downIndex < 0 ? '' : text.slice(downIndex);

/* ---------------------------------------------------------------- 静态检查 */

const createdTables = uniq([...up.matchAll(/CREATE TABLE\s+(t_[a-z0-9_]+)/gi)].map((m) => m[1].toLowerCase()));
const addedColumns = uniq([...up.matchAll(/ALTER TABLE\s+(t_[a-z0-9_]+)\s+ADD\s+([a-z0-9_]+)/gi)]
  .map((m) => `${m[1].toLowerCase()}.${m[2].toLowerCase()}`));
const createdIndexes = uniq([...up.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+([A-Za-z0-9_]+)/gi)].map((m) => m[1].toLowerCase()));

const droppedTables = uniq([...down.matchAll(/DROP TABLE\s+(t_[a-z0-9_]+)/gi)].map((m) => m[1].toLowerCase()));
const droppedColumns = uniq([...down.matchAll(/ALTER TABLE\s+(t_[a-z0-9_]+)\s+DROP COLUMN\s+([a-z0-9_]+)/gi)]
  .map((m) => `${m[1].toLowerCase()}.${m[2].toLowerCase()}`));
const droppedIndexes = uniq([...down.matchAll(/DROP INDEX\s+([A-Za-z0-9_]+)\s+ON/gi)].map((m) => m[1].toLowerCase()));

for (const table of createdTables) {
  if (!droppedTables.includes(table)) fail(`新建表 ${table} 在 DOWN 段缺少 DROP TABLE（不可回滚）`);
}
for (const column of addedColumns) {
  if (!droppedColumns.includes(column)) fail(`新增列 ${column} 在 DOWN 段缺少 DROP COLUMN（不可回滚）`);
}
for (const index of createdIndexes) {
  if (!droppedIndexes.includes(index)) fail(`新建索引 ${index} 在 DOWN 段缺少 DROP INDEX（不可回滚）`);
}

for (const m of up.matchAll(/CREATE TABLE\s+(t_[a-z0-9_]+)/gi)) {
  const table = m[1];
  const before = up.slice(Math.max(0, m.index - 220), m.index);
  if (!before.includes(`OBJECT_ID('${table}'`) || !/IS NULL/i.test(before)) {
    fail(`CREATE TABLE ${table} 前缺少 IF OBJECT_ID('${table}','U') IS NULL 守卫（重复执行会失败）`);
  }
}
for (const m of up.matchAll(/ALTER TABLE\s+(t_[a-z0-9_]+)\s+ADD\s+([a-z0-9_]+)/gi)) {
  const before = up.slice(Math.max(0, m.index - 200), m.index);
  if (!before.includes(`COL_LENGTH('${m[1]}'`) || !/IS NULL/i.test(before)) {
    fail(`ALTER TABLE ${m[1]} ADD ${m[2]} 前缺少 IF COL_LENGTH('${m[1]}','${m[2]}') IS NULL 守卫`);
  }
}
for (const m of up.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+([A-Za-z0-9_]+)/gi)) {
  const before = up.slice(Math.max(0, m.index - 260), m.index);
  if (!before.includes(`name = '${m[1]}'`)) fail(`CREATE INDEX ${m[1]} 前缺少 sys.indexes 的 IF NOT EXISTS 守卫`);
}

const FORBIDDEN = [
  { re: /\bCREATE\s+DATABASE\b/i, msg: '禁止 CREATE DATABASE' },
  { re: /\bALTER\s+DATABASE\b/i, msg: '禁止 ALTER DATABASE' },
  { re: /\bDROP\s+DATABASE\b/i, msg: '禁止 DROP DATABASE' },
  { re: /^\s*USE\s+[A-Za-z_]/im, msg: '禁止 USE 其他库' },
  { re: /\bOPENROWSET\b/i, msg: '禁止 OPENROWSET' },
  { re: /\bOPENQUERY\b/i, msg: '禁止 OPENQUERY' },
  { re: /\bsp_addlinkedserver\b/i, msg: '禁止链接服务器' },
  { re: /\bxp_cmdshell\b/i, msg: '禁止 xp_cmdshell' },
];
for (const rule of FORBIDDEN) if (rule.re.test(text)) fail(rule.msg);
for (const m of text.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*dbo\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)/gi)) {
  if (m[1].toUpperCase() !== 'CN_AME') fail(`跨库三段式引用 ${m[0]}（只允许 CN_AME）`);
}
for (const m of text.matchAll(/(?<![Nn])'[^'\r\n]*[㐀-鿿][^'\r\n]*'/g)) {
  fail(`中文常量未加 N 前缀：${m[0].slice(0, 40)}`);
}

const whitelist = new Set();
if (fs.existsSync(CLAUDE_MD)) {
  for (const m of read(CLAUDE_MD).matchAll(/\bt_[a-z0-9_]+\b/g)) whitelist.add(m[0]);
  notes.push(`CLAUDE.md 白名单已登记表 ${whitelist.size} 张`);
} else {
  fail('找不到 CLAUDE.md，无法核对白名单');
}
const scopeTables = new Set();
if (fs.existsSync(SCOPE_CHECK)) {
  const scopeText = read(SCOPE_CHECK);
  const block = scopeText.slice(scopeText.indexOf('ALLOWED_TABLES'), scopeText.indexOf('ALLOWED_PREFIXES'));
  for (const m of block.matchAll(/'(t_[a-z0-9_]+)'/g)) scopeTables.add(m[1]);
  notes.push(`db-scope-check 白名单 ${scopeTables.size} 张`);
} else {
  fail('找不到 db-scope-check.cjs');
}
for (const table of createdTables) {
  if (!whitelist.has(table)) fail(`新建表 ${table} 未登记 CLAUDE.md 白名单`);
  if (!scopeTables.has(table)) fail(`新建表 ${table} 未登记 db-scope-check ALLOWED_TABLES`);
}

/* -------------------------------------------------------- 三方对齐：解析 */

/** 定义归一化：去命名约束、提取类型/空值/主键/默认值。 */
function normalizeDef(definition) {
  const cleaned = definition.replace(/\s+CONSTRAINT\s+[A-Za-z0-9_]+/gi, ' ').replace(/\s+/g, ' ').trim();
  const upper = cleaned.toUpperCase();
  const defaultMatch = /\bDEFAULT\s+(.+)$/i.exec(cleaned);
  const defaultValue = defaultMatch ? normalizeDefault(defaultMatch[1]) : null;
  const type = upper
    .replace(/\s*PRIMARY\s+KEY\b/g, ' ')
    .replace(/\s*NOT\s+NULL\b/g, ' ')
    .replace(/\bDEFAULT\b.*$/, ' ')
    .replace(/\bNULL\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    type,
    nullable: !/\bNOT\s+NULL\b/i.test(cleaned),
    pk: /\bPRIMARY\s+KEY\b/i.test(cleaned),
    defaultValue,
  };
}

function normalizeDefault(value) {
  return value
    .trim()
    .toUpperCase()
    .replace(/^N(?=')/, '')
    .replace(/\s+/g, ' ');
}

/** 从文本中取 CREATE TABLE 的列定义块（按括号配对截取，兼容 SYSUTCDATETIME() 嵌套）。 */
function tableColumns(source, table) {
  const match = new RegExp(`CREATE TABLE\\s+${table}\\s*\\(`, 'i').exec(source);
  if (!match) return null;
  const start = match.index + match[0].length;
  let depth = 1;
  let end = -1;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1;
    else if (source[i] === ')') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return null;
  const columns = [];
  for (const rawLine of source.slice(start, end).split(/\r?\n/)) {
    const line = rawLine.trim().replace(/,$/, '');
    if (!line || line.startsWith('--')) continue;
    const m = /^([a-z0-9_]+)\s+(.+)$/i.exec(line);
    if (!m) continue;
    columns.push({ name: m[1].toLowerCase(), ...normalizeDef(m[2]) });
  }
  return columns;
}

const sqlRaw = read(SQL_FILE);
const migrateRaw = fs.existsSync(MIGRATE_FILE) ? read(MIGRATE_FILE) : '';
if (!migrateRaw) fail('找不到 app/api/scripts/migrate.ts');

const sqlColumns = {};
const migrateColumns = {};
for (const table of TARGET_TABLES) {
  const fromSql = tableColumns(up, table);
  const fromMigrate = migrateRaw ? tableColumns(migrateRaw, table) : null;
  if (!fromSql) fail(`SQL 文件缺少表 ${table} 的 CREATE TABLE 定义`);
  if (!fromMigrate) fail(`migrate.ts 缺少表 ${table} 的 DDL`);
  sqlColumns[table] = fromSql ?? [];
  migrateColumns[table] = fromMigrate ?? [];
  if (fromSql && fromMigrate) compareColumns(table, fromSql, fromMigrate, 'SQL', 'migrate.ts');
}

function compareColumns(label, left, right, leftName, rightName) {
  const leftNames = left.map((row) => row.name);
  const rightNames = right.map((row) => row.name);
  if (leftNames.join(',') !== rightNames.join(',')) {
    fail(`${label} 列名/顺序不一致：${leftName} [${leftNames.join(', ')}] vs ${rightName} [${rightNames.join(', ')}]`);
    return;
  }
  for (let i = 0; i < left.length; i += 1) {
    for (const key of ['type', 'nullable', 'pk', 'defaultValue']) {
      if (left[i][key] !== right[i][key]) {
        fail(`${label}.${left[i].name} 的 ${key} 不一致：${leftName}=${left[i][key]} / ${rightName}=${right[i][key]}`);
      }
    }
  }
}

/** 实体装饰器 → 列定义（与 DDL 同口径）。 */
function entityColumns(file) {
  const full = path.join(ENTITY_DIR, file);
  if (!fs.existsSync(full)) return null;
  const source = read(full);
  const columns = [];
  const decoratorRe = /@(PrimaryColumn|Column|CreateDateColumn|UpdateDateColumn)\(([^)]*)\)\s*(?:@\w+\([^)]*\)\s*)*([a-z0-9_]+)\??\s*:\s*([^;]+);/g;
  for (const m of source.matchAll(decoratorRe)) {
    const [, kind, rawOptions, name] = m;
    const options = rawOptions || '';
    const nullable = /nullable:\s*true/.test(options);
    const length = /length:\s*(\d+)/.exec(options);
    const decimal = /type:\s*'decimal'/.test(options);
    const intType = /type:\s*'int'/.test(options);
    const precision = /precision:\s*(\d+)/.exec(options);
    const scale = /scale:\s*(\d+)/.exec(options);
    const defaultMatch = /default:\s*([^,}]+)/.exec(options);
    let type = 'NVARCHAR';
    if (kind === 'CreateDateColumn' || kind === 'UpdateDateColumn') type = 'DATETIME2';
    else if (decimal) type = `DECIMAL(${precision ? precision[1] : 18},${scale ? scale[1] : 0})`;
    else if (intType) type = 'INT';
    else if (length) type = `NVARCHAR(${length[1]})`;
    columns.push({
      name: name.toLowerCase(),
      type,
      nullable,
      pk: kind === 'PrimaryColumn',
      defaultValue: kind === 'CreateDateColumn' || kind === 'UpdateDateColumn'
        ? 'SYSUTCDATETIME()'
        : defaultMatch ? normalizeDefault(defaultMatch[1].replace(/^['"]|['"]$/g, (q) => q)) : null,
    });
  }
  return columns;
}

const entityReport = [];
for (const table of TARGET_TABLES) {
  const file = ENTITY_FILES[table];
  const columns = entityColumns(file);
  if (!columns) {
    fail(`找不到实体文件 ${file}`);
    continue;
  }
  if (sqlColumns[table] && sqlColumns[table].length > 0) compareColumns(table, sqlColumns[table], columns, 'SQL', file);
  entityReport.push({ table, file, columns: columns.length, entity: columns });
}

/** 索引：SQL 与 migrate.ts 的名称、唯一性、表、列必须一致。 */
function parseIndexes(source) {
  const out = new Map();
  for (const m of source.matchAll(/CREATE\s+(UNIQUE\s+)?INDEX\s+([A-Za-z0-9_]+)\s+ON\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/gi)) {
    out.set(m[2].toLowerCase(), {
      unique: Boolean(m[1]),
      table: m[3].toLowerCase(),
      columns: m[4].split(',').map((row) => row.trim().toLowerCase()).join(','),
    });
  }
  return out;
}
const sqlIndexes = parseIndexes(up);
const migrateIndexes = migrateRaw ? parseIndexes(migrateRaw) : new Map();
for (const [name, definition] of sqlIndexes) {
  const other = migrateIndexes.get(name);
  if (!other) {
    fail(`索引 ${name} 在 migrate.ts 中缺失`);
    continue;
  }
  for (const key of ['unique', 'table', 'columns']) {
    if (definition[key] !== other[key]) {
      fail(`索引 ${name} 的 ${key} 不一致：SQL=${definition[key]} / migrate.ts=${other[key]}`);
    }
  }
}

/** plan_item.route_node_id 三方一致。 */
const planItemColumnSql = new RegExp(`ALTER TABLE\\s+t_line_balance_plan_item\\s+ADD\\s+${PLAN_ITEM_COLUMN}\\s+NVARCHAR\\(36\\)\\s+NULL`, 'i')
  .test(up);
const planItemColumnMigrate = new RegExp(`ALTER TABLE\\s+t_line_balance_plan_item\\s+ADD\\s+${PLAN_ITEM_COLUMN}\\s+NVARCHAR\\(36\\)\\s+NULL`, 'i')
  .test(migrateRaw);
const planItemEntityColumns = entityColumns(PLAN_ITEM_ENTITY) ?? [];
const planItemEntityColumn = planItemEntityColumns.find((row) => row.name === PLAN_ITEM_COLUMN);
if (!planItemColumnSql) fail(`SQL 缺少 t_line_balance_plan_item.${PLAN_ITEM_COLUMN} NVARCHAR(36) NULL`);
if (!planItemColumnMigrate) fail(`migrate.ts 缺少 t_line_balance_plan_item.${PLAN_ITEM_COLUMN} 列升级`);
if (!planItemEntityColumn) fail(`实体 ${PLAN_ITEM_ENTITY} 缺少 ${PLAN_ITEM_COLUMN} 列`);
else if (!planItemEntityColumn.nullable || planItemEntityColumn.type !== 'NVARCHAR(36)') {
  fail(`${PLAN_ITEM_ENTITY}.${PLAN_ITEM_COLUMN} 必须为 NVARCHAR(36) NULL，实际 ${planItemEntityColumn.type} nullable=${planItemEntityColumn.nullable}`);
}

/* ------------------------------------------------------------ 输出报告 */

const statements = (up.match(/;\s*$/gm) ?? []).length;
console.log(`迁移脚本：${path.relative(ROOT, SQL_FILE)}`);
console.log(`  UP 语句 ${statements} 条：新建表 ${createdTables.length} 张、新增列 ${addedColumns.length} 个、新建索引 ${createdIndexes.length} 个`);
console.log(`  DOWN 回滚：DROP TABLE ${droppedTables.length} / DROP COLUMN ${droppedColumns.length} / DROP INDEX ${droppedIndexes.length}`);
console.log('  执行方式：未建立数据库连接（静态解析校验，未做任何 DDL）');
for (const note of notes) console.log(`  · ${note}`);

console.log('\n三方对齐（SQL ↔ migrate.ts ↔ 实体）：');
for (const table of TARGET_TABLES) {
  const sql = sqlColumns[table] ?? [];
  const migrated = migrateColumns[table] ?? [];
  const entity = entityReport.find((row) => row.table === table);
  const sameColumns = sql.length > 0 && sql.length === migrated.length
    && sql.map((row) => row.name).join(',') === migrated.map((row) => row.name).join(',');
  console.log(`  ${table}: SQL ${sql.length} 列 / migrate.ts ${migrated.length} 列 / ${entity ? entity.file : '(缺实体)'} ${entity ? entity.columns : 0} 列`
    + ` → ${sameColumns ? '列结构一致' : '存在差异'}`);
  for (const row of sql) {
    const target = (entity?.entity ?? []).find((col) => col.name === row.name);
    console.log(`    ${row.name.padEnd(18)} ${row.type.padEnd(14)} ${row.nullable ? 'NULL' : 'NOT NULL'}`
      + `${row.pk ? ' PK' : ''}${row.defaultValue ? ` DEFAULT ${row.defaultValue}` : ''}`
      + `  | 实体 ${target ? `${target.type} ${target.nullable ? 'NULL' : 'NOT NULL'}${target.pk ? ' PK' : ''}` : '缺失'}`);
  }
}
console.log(`  t_line_balance_plan_item.${PLAN_ITEM_COLUMN}: SQL ${planItemColumnSql ? '✔' : '✘'} /`
  + ` migrate.ts ${planItemColumnMigrate ? '✔' : '✘'} / 实体 ${planItemEntityColumn ? '✔' : '✘'}`);
for (const [name, definition] of sqlIndexes) {
  console.log(`  索引 ${name}${definition.unique ? '（UNIQUE）' : ''} ON ${definition.table} (${definition.columns})`
    + ` → migrate.ts ${migrateIndexes.has(name) ? '一致' : '缺失'}`);
}

if (problems.length > 0) {
  console.error(`\n✗ 迁移校验失败（${problems.length} 项）：`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log('\n✓ 迁移校验通过：UP/DOWN 成对可回滚、幂等守卫齐全、无越界 SQL、SQL/migrate.ts/实体逐列一致。');
