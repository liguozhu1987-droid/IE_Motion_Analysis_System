const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  loadCapacityConfig,
} = require('../dist/src/modules/videos/derivative-capacity');
const {
  assertDiskReserve,
  readAvailableBytes,
  readSourceVideoFiles,
  assertSourceCapacity,
} = require('../dist/src/modules/videos/video-storage-capacity');

const config = loadCapacityConfig({
  VIDEO_SOURCE_MAX_GB: '5',
  VIDEO_MIN_FREE_GB: '5',
});
const sourceLimit = 5 * 1024 ** 3;
const freeReserve = 5 * 1024 ** 3;

assertSourceCapacity(sourceLimit - 1, 1, config);
assertSourceCapacity(sourceLimit, 0, config);
assert.throws(
  () => assertSourceCapacity(sourceLimit, 1, config),
  (error) => error.status === 507 && /5GB/.test(error.message),
);
assertDiskReserve(freeReserve + 100, 100, config);
assert.throws(
  () => assertDiskReserve(freeReserve + 99, 100, config),
  (error) => error.status === 507 && /5GB/.test(error.message),
);

const defaults = loadCapacityConfig({});
assert.equal(defaults.sourceMaxGb, 5);
assert.equal(defaults.minFreeGb, 5);
assert.equal(defaults.sourceMaxGbConfigured, false);
assert.equal(defaults.minFreeGbConfigured, false);

const invalid = loadCapacityConfig({
  VIDEO_SOURCE_MAX_GB: '0',
  VIDEO_MIN_FREE_GB: 'nope',
});
assert.equal(invalid.sourceMaxGb, null);
assert.equal(invalid.minFreeGb, null);
assert.throws(() => assertSourceCapacity(0, 0, invalid), (error) => error.status === 503);
assert.throws(() => assertDiskReserve(Number.MAX_SAFE_INTEGER, 0, invalid), (error) => error.status === 503);

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'video-capacity-'));
try {
  fs.writeFileSync(path.join(directory, 'source.mp4'), Buffer.alloc(17));
  fs.writeFileSync(path.join(directory, 'notes.txt'), Buffer.alloc(31));
  fs.mkdirSync(path.join(directory, 'derived'));
  fs.writeFileSync(path.join(directory, 'derived', 'proxy.mp4'), Buffer.alloc(41));
  assert.deepEqual(readSourceVideoFiles(directory), [{ name: 'source.mp4', size: 17 }]);
  assert.ok(readAvailableBytes(directory) > 0);
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}

console.log('video storage capacity checks passed');
