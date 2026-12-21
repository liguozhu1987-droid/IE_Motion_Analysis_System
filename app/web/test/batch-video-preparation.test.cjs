const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-batch-video-preparation-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/video/batch-video-preparation.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

(async () => {
  try {
    const { uploadBatchVideosInOrder } = require(output);

    const events = [];
    const statuses = [];
    await uploadBatchVideosInOrder([
      { id: 'one', file: 'one.mp4' },
      { id: 'two', file: 'two.mov' },
      { id: 'three', file: 'three.mkv' },
    ], {
      upload: async (file, onProgress) => {
        events.push(`upload-start:${file}`);
        onProgress(50);
        if (file === 'one.mp4') throw new Error('test upload failure');
        events.push(`upload-end:${file}`);
        return { name: `${file}.server.mp4`, streaming: file === 'two.mov' };
      },
      enqueueTranscode: async (name) => { events.push(`enqueue:${name}`); },
      onStatus: (id, status, detail) => statuses.push({ id, status, detail }),
    });

    assert.deepEqual(events, [
      'upload-start:one.mp4',
      'upload-start:two.mov',
      'upload-end:two.mov',
      'enqueue:two.mov.server.mp4',
      'upload-start:three.mkv',
      'upload-end:three.mkv',
    ], 'uploads run sequentially, with streaming conversions enqueued before the next upload');
    assert.ok(statuses.some((status) =>
      status.id === 'one' && status.status === 'error' && status.detail.error === 'test upload failure'),
    'an upload failure is reported on that row');
    assert.ok(statuses.some((status) => status.id === 'two' && status.status === 'transcoding'),
      'streaming assets are sent to the server transcode queue');
    assert.ok(statuses.some((status) => status.id === 'three' && status.status === 'ready'),
      'a failed file does not prevent later files from completing');
  } finally {
    require('node:fs').rmSync(output, { force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
