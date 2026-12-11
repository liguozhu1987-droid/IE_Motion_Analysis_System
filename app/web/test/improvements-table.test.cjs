const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'ImprovementsPage.tsx'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'dashboard.css'), 'utf8');

assert.match(page, /improvements-table-scroll/, 'improvements table has a named scroll region');
assert.match(page, /improvements-table/, 'improvements table uses fixed layout class');
assert.match(page, /improvements-measure/, 'measure text uses bounded wrapping');
assert.match(page, /improvements-code/, 'station code uses wrapping class');
assert.match(css, /\.improvements-table\s*\{[^}]*table-layout:\s*fixed/s, 'table uses fixed column layout');
assert.match(css, /\.improvements-col-station\s*\{[^}]*width:\s*105px/s, 'station column is compact');
assert.match(css, /\.improvements-col-measure\s*\{[^}]*width:\s*330px/s, 'measure column receives adequate width');
assert.match(css, /\.improvements-col-action\s*\{[^}]*width:\s*128px/s, 'action column has stable width');
assert.doesNotMatch(page, /improvements-col-region|improvements-col-project/, 'nonessential region and project columns are removed');
assert.doesNotMatch(page, /improvements-col-report|>建议书</, 'proposal report column is removed');
assert.doesNotMatch(page, /SuggestionReport|setReport|openReport/, 'removed report column has no orphaned report UI');
assert.match(css, /\.improvements-code\s*\{[^}]*overflow-wrap:\s*anywhere/s, 'long station code wraps inside its column');
console.log('PASS: improvement task table uses bounded column widths and readable wrapping');
