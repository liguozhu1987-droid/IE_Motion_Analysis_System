const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const api = path.resolve(__dirname, '..');
const entity = fs.readFileSync(path.join(api, 'src/entities/audit-log.entity.ts'), 'utf8');
const service = fs.readFileSync(path.join(api, 'src/audit/audit.service.ts'), 'utf8');
const migration = fs.readFileSync(path.join(api, 'scripts/migrate.ts'), 'utf8');

assert.match(entity, /@Column\(\{ length: 128 \}\) action:/, 'AuditLog.action metadata must match NVARCHAR(128)');
assert.match(service, /action: clip\(action, 128\)/, 'AuditService must bound action to the column length');
assert.match(migration, /ALTER COLUMN action NVARCHAR\(128\)/, 'production migration must keep action at NVARCHAR(128)');

for (const action of [
  'post_stations_65d49b6d85eb4661b1f73de3c88ed09c_ai-waste_generate-manual',
  'post_stations_65d49b6d85eb4661b1f73de3c88ed09c_ai-suggestions_generate',
  'post_improvement-cases_d183110d-17c9-4a51-9dc7-71d015dd5b81_review',
  'patch_improvement-cases_d183110d-17c9-4a51-9dc7-71d015dd5b81_actuals',
  'post_improvement-cases_d183110d-17c9-4a51-9dc7-71d015dd5b81_verify',
]) {
  assert.ok(action.length > 64 && action.length <= 128, `unexpected audit action length ${action.length}`);
}

console.log('PASS audit action metadata, service limit, migration width, and reported route lengths');
