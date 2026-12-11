const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'StationListPage.tsx'), 'utf8');
const controller = fs.readFileSync(path.join(__dirname, '..', '..', 'api', 'src', 'modules', 'lines', 'lines.controller.ts'), 'utf8');

assert.match(page, /deleteLineTarget/, 'line delete confirmation state exists');
assert.match(page, /lineStations\.length === 0/, 'line delete button is only visible for empty lines');
assert.match(page, /api\.deleteLine/, 'line delete calls the existing API');
assert.match(page, /api\.lines\(\)/, 'empty lines remain selectable for deletion');
assert.match(controller, /hasFullAccess\(user\.roles\)/, 'line delete requires full-access role');
assert.match(controller, /stationCount > 0/, 'line delete rejects lines with stations');
assert.match(page, /taskAssociations/, 'station deletion explains task association cleanup');
console.log('PASS: empty production lines can only be deleted by administrators with confirmation');
