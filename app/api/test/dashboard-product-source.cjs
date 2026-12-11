const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'modules', 'dashboard', 'dashboard.service.ts'),
  'utf8',
);

assert.doesNotMatch(source, /if \(f\.product_type\) lineWhere\.product_type/, 'product filter must not use legacy line placeholder');
assert.match(source, /CMC\.dbo\.cbco_records/, 'product type comes from CMC project master data');
assert.match(source, /typ_of_roof/, 'CMC typ_of_roof is the authoritative product type');
assert.match(source, /types\.length === 0 \? '未配置' : types\.length === 1 \? types\[0\] : '多产品'/, 'line product type handles missing and mixed projects');
assert.match(source, /productTypeByLine/, 'dashboard output uses derived line product type');
console.log('PASS: dashboard product type derives from CMC project data');
