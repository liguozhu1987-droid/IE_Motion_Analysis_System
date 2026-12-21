const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ffmpeg = require('ffmpeg-static');
const { formatFfmpegExit, probeFfmpeg } = require('../dist/src/modules/videos/ffmpeg-health.js');

assert.ok(ffmpeg && fs.existsSync(ffmpeg), 'ffmpeg-static must provide its platform binary');
const available = probeFfmpeg(ffmpeg);
assert.equal(available.ok, true, available.detail);
assert.match(available.detail, /libx264 smoke encode passed/);

const missing = probeFfmpeg(path.join(__dirname, 'missing-ffmpeg.exe'));
assert.equal(missing.ok, false);
assert.match(missing.detail, /version probe failed/);
assert.match(formatFfmpegExit(3221225785, null), /3221225785/);
if (process.platform === 'win32') {
  assert.match(formatFfmpegExit(3221225785, null), /0xc0000139/);
}

console.log('PASS ffmpeg-static version and libx264 smoke checks; missing executable rejected');
