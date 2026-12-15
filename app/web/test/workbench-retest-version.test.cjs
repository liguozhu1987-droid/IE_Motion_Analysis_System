const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../src/pages/WorkbenchPage.tsx'), 'utf8');

assert.match(source, /api\.elements\(stationId, requestedVersion, taskId\)/);
assert.match(source, /readPendingRetestVersion\(stationId, taskId\)/);
assert.match(source, /writePendingRetestVersion\(stationId, taskId, res\.version\)/);
assert.match(source, /carrySegmentsToNewVersion\(res\.version\)/);
assert.match(source, /writeStoredSegments\(stationId, taskId, next\)/);
assert.match(source, /station: \{ \.\.\.station, version: elementRes\.version \}/);
assert.match(source, /readStoredDraft\(stationId, taskId, activeSegment\.segment_id, elementRes\.version\)/);
assert.match(source, /bol_version: loaded\?\.station\.version/);

const submitStart = source.indexOf('const submit = async () => {');
const retestStart = source.indexOf('const startRetest = async () => {', submitStart);
assert.ok(submitStart >= 0 && retestStart > submitStart, 'submit and retest handlers should be present');
assert.match(source.slice(submitStart, retestStart), /await load\(\{ discardLocal: true, version: res\.version \}\)/);
assert.match(source.slice(submitStart, retestStart), /clearPendingRetestVersion\(stationId, taskId\)/);

const cancelRetestStart = source.indexOf('const cancelRetest = async () => {', retestStart);
assert.ok(cancelRetestStart > retestStart, 'cancel retest handler should follow the retest handler');
assert.match(source.slice(retestStart, cancelRetestStart), /await load\(\{ version: res\.version \}\)/);

console.log('PASS: workbench keeps the retest revision through reload and submission');
