const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const page = fs.readFileSync(path.join(__dirname, '../src/pages/WorkbenchPage.tsx'), 'utf8');
const csv = fs.readFileSync(path.join(__dirname, '../src/workbench-csv.ts'), 'utf8');
const styles = fs.readFileSync(path.join(__dirname, '../src/styles/workbench.css'), 'utf8');

const reuseStart = page.indexOf('<label className="wb-cycle-reuse-inline">');
const moreStart = page.indexOf('className={`btn sm ghost wb-cycle-more-toggle', reuseStart);
assert.ok(reuseStart >= 0 && moreStart > reuseStart, 'frequent same-video reuse selector should be on the cycle row');
const primaryReuse = page.slice(reuseStart, moreStart);
assert.match(primaryReuse, /复用本视频循环/);
assert.match(primaryReuse, /copyDraftCycle\(value, cycle\.cycle_id\)/);
assert.match(primaryReuse, /cycleObservations\.filter\(\(item\) => item\.cycle_id !== cycle\.cycle_id\)/);

const extraStart = page.indexOf('className="wb-cycle-extra"', moreStart);
const extraEnd = page.indexOf('\n                    )}', extraStart);
assert.ok(extraStart >= 0 && extraEnd > extraStart, 'low-frequency cycle controls should remain in More');
const extraControls = page.slice(extraStart, extraEnd);
assert.match(extraControls, /另存为模板/);
assert.match(extraControls, /应用已保存模板/);
assert.match(extraControls, /applyCycleTemplate\(cycle\.cycle_id, cycle\.cycle_template_id\)/);
assert.doesNotMatch(extraControls, /复用本视频循环/);

assert.match(page, /f\.name === '设备动作' && waitModeControl/);
assert.match(page, /!sdFields\.some\(\(field\) => field\.name === '设备动作'\) && waitModeControl/);
assert.equal((page.match(/className="wb-wait-set wb-sd-wait"/g) || []).length, 1);
assert.doesNotMatch(page, /selectedTimeBucket === 'wait' && \(\s*<fieldset className="wb-wait-set"/);
assert.match(page, /checked=\{selectedElement\.wait_mode !== 'must_attend'\}/);
assert.match(page, /next\.wait_mode = next\.wait_mode \?\? 'free_to_leave'/);
assert.match(page, /timeBucketOf\(d\.type\) === 'wait' \? d\.wait_mode \?\? 'free_to_leave' : null/);
assert.match(page, /previousMachineDesc/, 'wait-mode machine description inherits from previous action');
assert.match(page, /f\.name === '设备动作' && selectedTimeBucket === 'wait'/, 'wait device action synchronizes machine description');
assert.match(page, /hidden=\{selectedTimeBucket === 'wait'\}/, 'duplicate machine description field is hidden for wait actions');
assert.match(page, /machineTimelineRows\.map/);
assert.match(page, /设备自主运行轨道/);
assert.match(page, /设备作业内容/);
assert.match(page, /if \(k === 'o' \|\| k === 'O'\) \{ e\.preventDefault\(\); setEndAtPlayhead\(\); return; \}/);
assert.match(page, /const setEndAtPlayhead = \(\) => \{\s*const key = selected;/);
assert.match(page, /setSelected\(key\);[\s\S]*设备区间已同步/);
assert.match(page, /tlPendingFocusMsRef\.current = result\.actualEndMs;\s*setTlFocusRequest\(\(request\) => request \+ 1\);/);
assert.match(page, /if \(tlPendingFocusMsRef\.current !== null\) return;/);
assert.match(page, /role="status" aria-live="polite" aria-atomic="true"/);
const cycleListStart = page.indexOf('<div className="wb-cycle-list">');
assert.ok(cycleListStart >= 0, 'cycle rows should have a dedicated list container');
assert.match(page.slice(cycleListStart, cycleListStart + 180), /\{\[\.\.\.cycleObservations\]\.reverse\(\)\.map/);
assert.match(page, /向下滚动可查看更早循环/);
assert.match(csv, /设备运行时长s/);
assert.match(styles, /\.wb-cycle-reuse-inline/);
assert.match(styles, /\.wb-sd-wait\s*\{\s*flex:\s*1 1 100%/);
assert.match(styles, /\.wb-machine-block/);

console.log('Workbench machine UI placement: PASS');
