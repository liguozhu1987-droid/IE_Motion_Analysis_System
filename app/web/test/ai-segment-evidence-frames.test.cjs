const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-ai-segment-evidence-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/ai-segment/evidence-frames.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

class FakeVideo {
  constructor(options = {}) {
    this.options = options;
    this.listeners = new Map();
    this.style = {};
    this.videoWidth = 1280;
    this.videoHeight = 720;
    this.duration = 30;
    this.seeking = false;
    this.presentedTime = 0;
    this._currentTime = 0;
    this.frameCallbacks = [];
    if (options.noFrameCallback) this.requestVideoFrameCallback = undefined;
  }

  set src(value) {
    this._src = value;
    setTimeout(() => this.dispatch('loadeddata'), 0);
  }

  addEventListener(type, callback, options = {}) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push({ callback, once: Boolean(options.once) });
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, callback) {
    this.listeners.set(type, (this.listeners.get(type) ?? [])
      .filter((listener) => listener.callback !== callback));
  }

  dispatch(type) {
    const listeners = [...(this.listeners.get(type) ?? [])];
    for (const listener of listeners) {
      listener.callback({ type, target: this });
      if (listener.once) this.removeEventListener(type, listener.callback);
    }
  }

  get currentTime() {
    return this._currentTime;
  }

  set currentTime(value) {
    this._currentTime = value;
    this.seeking = true;
    if (this.options.seekTimeout) return;
    setTimeout(() => {
      this.presentedTime = Math.floor(value * 25 + 1e-8) / 25;
      this.seeking = false;
      this.dispatch('seeked');
      const callbacks = this.frameCallbacks.splice(0);
      for (const callback of callbacks) callback(0, { mediaTime: this.presentedTime });
    }, 0);
  }

  requestVideoFrameCallback(callback) {
    if (this.options.frameTimeout) return 1;
    if (this.seeking) {
      this.frameCallbacks.push(callback);
    } else {
      setTimeout(() => callback(0, { mediaTime: this.presentedTime }), 0);
    }
    return 1;
  }

  remove() {
    this.removed = true;
  }
}

class FakeCanvas {
  constructor(drawnTimes) {
    this.drawnTimes = drawnTimes;
  }

  getContext() {
    return { drawImage: (video) => this.drawnTimes.push(video.presentedTime) };
  }

  toDataURL() {
    return 'data:image/jpeg;base64,frame';
  }
}

async function main() {
  const drawnTimes = [];
  const videos = [];
  global.document = {
    createElement(tag) {
      if (tag === 'video') {
        const video = new FakeVideo(global.nextVideoOptions ?? {});
        videos.push(video);
        return video;
      }
      if (tag === 'canvas') return new FakeCanvas(drawnTimes);
      throw new Error(`Unexpected element: ${tag}`);
    },
    body: { appendChild() {} },
  };

  try {
    const { openEvidenceFrameGrabber } = require(output);
    let pass = 0;
    const ok = (name, condition) => {
      assert.ok(condition, name);
      pass += 1;
      console.log('  ok  ', name);
    };

    const grabber = await openEvidenceFrameGrabber('local-video', 100);
    const [frame] = await grabber.grab([12493]);
    ok('25fps 片源按实际呈现 PTS 吸附到最近帧',
      Math.round(frame.mediaTimeMs / 40) === 312 && Math.abs(frame.mediaTimeMs - 12480) < 0.001);
    ok('画布使用 mediaTime 对应画面，而非 currentTime 请求值',
      drawnTimes[0] === 12.48 && videos[0].currentTime !== 12.493);
    ok('抓帧结果同时保留请求时间与实际呈现时间',
      frame.requestedTimeMs === 12493 && frame.mediaTimeMs === 12480
        && frame.url === 'data:image/jpeg;base64,frame');
    grabber.close();
    ok('关闭抓帧器会移除离屏视频', videos[0].removed === true);
    const midpointGrabber = await openEvidenceFrameGrabber('local-video', 100);
    const [midpoint, tie] = await midpointGrabber.grab([12913, 12900]);
    ok('浏览器向前落帧时会探测并选择更近的下一帧',
      Math.abs(midpoint.mediaTimeMs - 12920) < 0.001 && Math.abs(drawnTimes[1] - 12.92) < 0.000001);
    ok('恰在两帧中点时按帧网格规则选择后帧',
      Math.abs(tie.mediaTimeMs - 12920) < 0.001 && Math.abs(drawnTimes[2] - 12.92) < 0.000001);
    midpointGrabber.close();

    global.nextVideoOptions = { frameTimeout: true };
    const stalled = await openEvidenceFrameGrabber('local-video', 20);
    await assert.rejects(stalled.grab([1000]), /未能确认实际呈现帧/);
    ok('呈现帧回调超时会拒绝，不会输出旧帧', drawnTimes.length === 3);
    stalled.close();

    global.nextVideoOptions = { seekTimeout: true };
    const unseekable = await openEvidenceFrameGrabber('local-video', 20);
    await assert.rejects(unseekable.grab([1000]), /未能确认实际呈现帧/);
    ok('seeked 超时会拒绝，不会继续截图', drawnTimes.length === 3);
    unseekable.close();

    global.nextVideoOptions = { noFrameCallback: true };
    const unsupported = await openEvidenceFrameGrabber('local-video', 100);
    await assert.rejects(unsupported.grab([1000]), /requestVideoFrameCallback/);
    ok('缺少 mediaTime 能力时明确失败，不回退到 currentTime', drawnTimes.length === 3);
    unsupported.close();

    console.log(`\n结果: ${pass} 通过 / 0 失败`);
  } finally {
    delete global.document;
    delete global.nextVideoOptions;
    delete require.cache[require.resolve(output)];
    fs.unlinkSync(output);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
