const assert = require('assert');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');
const fs = require('fs');

const output = path.join(os.tmpdir(), `ie-ai-segment-environment-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'ai-segment-environment-guard-entry.mjs')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

async function main() {
  try {
    const {
      analyzeMotion,
      detectMotionEnvironmentIssue,
      MotionEnvironmentGuardError,
    } = require(output);
    let pass = 0;
    const ok = (name, condition) => {
      assert.ok(condition, name);
      pass += 1;
      console.log('  ok  ', name);
    };
    const sample = (overrides = {}) => ({
      meanLuminanceDelta: 0,
      changedAreaRatio: 0,
      changedTileRatio: 0,
      dominantChangeDirectionRatio: 0,
      ...overrides,
    });

    ok('静态画面不触发护栏', detectMotionEnvironmentIssue([sample()]) === null);
    ok('局部运动不触发全局环境护栏', detectMotionEnvironmentIssue(Array(3).fill(sample({
      changedAreaRatio: 0.18,
      changedTileRatio: 0.25,
      dominantChangeDirectionRatio: 0.6,
    }))) === null);
    ok('操作区大范围同向亮度突变触发光照护栏',
      detectMotionEnvironmentIssue([sample({
        meanLuminanceDelta: 18,
        changedAreaRatio: 0.9,
        changedTileRatio: 1,
        dominantChangeDirectionRatio: 0.95,
      })])?.kind === 'lighting-change');
    const driftSample = sample({
      changedAreaRatio: 0.38,
      changedTileRatio: 0.8,
      dominantChangeDirectionRatio: 0.55,
    });
    ok('持续多区域变化触发机位漂移护栏',
      detectMotionEnvironmentIssue([driftSample, driftSample, driftSample])?.kind === 'camera-shift');
    ok('单次中等范围变化不会误报机位漂移',
      detectMotionEnvironmentIssue([driftSample]) === null);

    const expectAnalysisToStop = async (pixelAt, expectedKind, expectedDrawCount, name) => {
      const originalDocument = global.document;
      let drawCount = 0;
      let currentTime = 0;
      const pixels = new Uint8ClampedArray(240 * 135 * 4);
      const context = {
        drawImage(video) {
          drawCount += 1;
          currentTime = video.currentTime;
        },
        getImageData() {
          for (let i = 0; i < pixels.length; i += 4) {
            const value = pixelAt(i / 4, currentTime);
            pixels[i] = value;
            pixels[i + 1] = value;
            pixels[i + 2] = value;
            pixels[i + 3] = 255;
          }
          return { data: pixels };
        },
      };
      global.document = {
        createElement: () => ({ getContext: () => context }),
      };
      const listeners = new Set();
      const video = {
        duration: 1,
        seekable: { length: 0 },
        _currentTime: 0,
        get currentTime() { return this._currentTime; },
        set currentTime(value) {
          this._currentTime = value;
          for (const listener of [...listeners]) listener();
        },
        addEventListener: (_type, listener) => listeners.add(listener),
        removeEventListener: (_type, listener) => listeners.delete(listener),
      };
      try {
        await assert.rejects(
          () => analyzeMotion(video),
          (error) => error instanceof MotionEnvironmentGuardError && error.issue.kind === expectedKind,
        );
        ok(name, drawCount === expectedDrawCount);
      } finally {
        if (originalDocument === undefined) delete global.document;
        else global.document = originalDocument;
      }
    };

    await expectAnalysisToStop(
      (_pixel, time) => time >= 0.3 ? 110 : 40,
      'lighting-change',
      4,
      '检测到光照突变即停止分析且不进入候选生成',
    );
    await expectAnalysisToStop(
      (pixel, time) => time < 0.1 ? 127 : (pixel % 2 === 0 ? 0 : 255),
      'camera-shift',
      2,
      '检测到操作区严重变化即停止分析且不进入候选生成',
    );

    console.log(`\n结果: ${pass} 通过 / 0 失败`);
  } finally {
    delete require.cache[require.resolve(output)];
    fs.unlinkSync(output);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
