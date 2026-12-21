// TAG: NON_PRODUCTION
// CATEGORY: TEST_ONLY
// STATUS: ACTIVE
// SYSTEM_IMPACT: NONE
// DO_NOT_IMPORT_IN_RUNTIME: TRUE
// PURPOSE: Verify video-only compatibility decisions and MP4 remux output.

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ffmpeg = require('ffmpeg-static');
const { VideosService } = require('../dist/src/modules/videos/videos.service');
const { buildStream, buildFullTranscode } = require('../dist/src/modules/videos/derivative-build');
const { probeVideoMeta } = require('../dist/src/modules/videos/derivative-ffmpeg');

async function main() {
  const service = Object.create(VideosService.prototype);
  service.ffmpegPath = ffmpeg;
  service.log = { log() {}, warn() {} };
  const mp4WithUnsupportedAudio = {
    container: 'mov,mp4,m4a,3gp,3g2,mj2',
    videoCodec: 'h264',
    audioCodec: 'ac3',
    width: 1280,
    height: 720,
    durationS: 1,
    pixelFormat: 'yuv420p',
  };
  assert.strictEqual(
    service.needsTranscode(mp4WithUnsupportedAudio, '.mp4'),
    false,
    'an unsupported audio codec must not trigger video transcoding',
  );
  assert.strictEqual(service.needsTranscode({
    ...mp4WithUnsupportedAudio,
    videoCodec: 'hevc',
    audioCodec: null,
  }, '.mp4'), true, 'unsupported video codecs must still require compatibility processing');
  assert.strictEqual(service.needsTranscode({
    ...mp4WithUnsupportedAudio,
    pixelFormat: 'yuv422p',
  }, '.mp4'), true, 'unsupported H.264 pixel formats must require compatibility processing');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ie-video-remux-'));
  try {
    const source = path.join(tempDir, 'source.mkv');
    const output = path.join(tempDir, 'output.mp4');
    childProcess.execFileSync(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=12',
      '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=44100',
      '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-f', 'matroska', source,
    ], { stdio: 'ignore' });
    const probe = await service.probe(source);
    const mode = await service.transcode(ffmpeg, source, output, probe);
    assert.strictEqual(mode, 'remuxed', 'compatible H.264 in MKV must use stream copy');

    const outputInfo = childProcess.spawnSync(ffmpeg, ['-hide_banner', '-i', output], { encoding: 'utf8' });
    const outputProbe = outputInfo.stderr || '';
    assert.match(outputProbe, /Video: h264/, 'remux output must preserve the H.264 stream');
    assert.doesNotMatch(outputProbe, /Audio:/, 'remux output must omit audio');

    const meta = await probeVideoMeta(ffmpeg, source);
    const progress = [];
    const stream = await buildStream(ffmpeg, source, tempDir, meta, null, (seconds) => progress.push(seconds));
    assert.ok(fs.existsSync(stream.path), 'HLS playlist must be generated');
    const streamFiles = fs.readdirSync(path.join(tempDir, 'stream'));
    assert.ok(streamFiles.some((file) => file.endsWith('.ts')), 'HLS stream must contain playable segments');
    const streamProbe = childProcess.spawnSync(ffmpeg, ['-hide_banner', '-i', stream.path], { encoding: 'utf8' }).stderr || '';
    assert.match(streamProbe, /Video: h264/, 'HLS stream must preserve H.264 video');
    assert.doesNotMatch(streamProbe, /Audio:/, 'HLS stream must omit audio');
    assert.ok(progress.length > 0, 'FFmpeg progress events must be parsed for background progress reporting');

    const full = await buildFullTranscode(ffmpeg, source, tempDir, 'libx264', meta);
    assert.ok(fs.existsSync(full.path), 'explicit full transcode must produce an MP4');
    const fullProbe = childProcess.spawnSync(ffmpeg, ['-hide_banner', '-i', full.path], { encoding: 'utf8' }).stderr || '';
    assert.match(fullProbe, /Video: h264/, 'full transcode must produce H.264 video');
    assert.doesNotMatch(fullProbe, /Audio:/, 'full transcode must omit audio');

    service.filePathOf = () => source;
    const estimate = await service.estimateTranscode('source.mp4');
    assert.ok(estimate.sample_seconds > 0 && estimate.sample_seconds <= 8, 'estimate must use a bounded measured sample');
    assert.ok(estimate.estimate_seconds_min > 0, 'estimate minimum must be positive');
    assert.ok(estimate.estimate_seconds_max >= estimate.estimate_seconds_min, 'estimate range must be ordered');
    assert.ok(['h264_qsv', 'h264_nvenc', 'libx264'].includes(estimate.encoder), 'estimate must report the measured encoder');
    console.log('PASS: audio does not trigger re-encoding; remux, HLS, progress, MP4 conversion, and measured time estimate work');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
