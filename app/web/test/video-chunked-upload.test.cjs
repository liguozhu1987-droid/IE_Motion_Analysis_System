const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const output = path.join(os.tmpdir(), `ie-video-chunked-upload-${process.pid}.cjs`);
const chunkBytes = 8 * 1024 * 1024;
const requests = [];
const directCalls = [];
const progress = [];

class MockFormData {
  constructor() {
    this.fields = [];
  }

  append(name, value) {
    this.fields.push([name, value]);
  }

  get(name) {
    return this.fields.find(([key]) => key === name)?.[1];
  }
}

class MockXhr {
  constructor() {
    this.upload = {};
    this.headers = {};
  }

  open(method, url) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name, value) {
    this.headers[name] = value;
  }

  send(body) {
    requests.push(this);
    this.body = body;
    this.upload.onprogress?.({
      lengthComputable: true,
      loaded: body.get('file').size,
    });
    const url = new URL(this.url, 'http://localhost');
    const index = Number(url.searchParams.get('chunkIndex'));
    const total = Number(url.searchParams.get('chunkTotal'));
    this.status = 200;
    this.responseText = JSON.stringify(index < total - 1
      ? { received: index + 1, total }
      : { url: '/videos/pa40.mp4', name: 'pa40.mp4' });
    this.onload();
  }
}

async function main() {
  await esbuild.build({
    entryPoints: [path.join(__dirname, '../src/video/chunkedUpload.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: output,
    logLevel: 'silent',
    plugins: [{
      name: 'mock-api',
      setup(build) {
        build.onResolve({ filter: /^\.\.\/api$/ }, () => ({
          path: 'api-mock',
          namespace: 'mock',
        }));
        build.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents: `
            export const BASE = '/api';
            export const getAccessToken = () => 'test-token';
            export const refreshTokens = async () => true;
            export const api = { videos: { uploadWithProgress: (...args) => globalThis.__directUpload(...args) } };
          `,
          loader: 'js',
        }));
      },
    }],
  });

  const previous = {
    FormData: globalThis.FormData,
    XMLHttpRequest: globalThis.XMLHttpRequest,
    directUpload: globalThis.__directUpload,
  };
  try {
    globalThis.FormData = MockFormData;
    globalThis.XMLHttpRequest = MockXhr;
    globalThis.__directUpload = (...args) => {
      directCalls.push(args);
      return Promise.resolve({ url: '/videos/small.mp4', name: 'small.mp4' });
    };
    const { uploadVideo } = require(output);

    const largeFile = {
      name: 'PA40.mp4',
      size: chunkBytes + 17,
      slice: (start, end) => ({ size: end - start }),
    };
    const uploaded = await uploadVideo(largeFile, {
      raw: true,
      onProgress: (value) => progress.push(value),
    });
    assert.strictEqual(uploaded.name, 'pa40.mp4');
    assert.strictEqual(directCalls.length, 0, 'large files must not use the single-request uploader');
    assert.strictEqual(requests.length, 2, 'file above 8 MiB must upload in two chunks');
    assert.ok(requests[0].url.includes('chunkIndex=0'));
    assert.ok(requests[0].url.includes('chunkTotal=2'));
    assert.ok(requests[1].url.includes('chunkIndex=1'));
    assert.strictEqual(requests[0].headers.Authorization, 'Bearer test-token');
    assert.strictEqual(requests[0].body.get('file').size, chunkBytes);
    assert.strictEqual(requests[1].body.get('file').size, 17);
    assert.strictEqual(requests[0].body.get('originalname'), 'PA40.mp4');
    assert.strictEqual(requests[0].body.get('raw'), '1');
    assert.strictEqual(requests[1].body.get('originalname'), undefined);
    assert.strictEqual(progress[progress.length - 1], 100);

    const smallFile = { name: 'small.mp4', size: chunkBytes };
    await uploadVideo(smallFile, { raw: true });
    assert.strictEqual(directCalls.length, 1, 'files at the 8 MiB threshold must keep direct upload');
    assert.strictEqual(directCalls[0][0], smallFile);
    assert.strictEqual(directCalls[0][2], true, 'raw mode must pass through direct upload');
    console.log('PASS: large uploads chunk; threshold-size uploads stay direct');
  } finally {
    globalThis.FormData = previous.FormData;
    globalThis.XMLHttpRequest = previous.XMLHttpRequest;
    if (previous.directUpload === undefined) delete globalThis.__directUpload;
    else globalThis.__directUpload = previous.directUpload;
    delete require.cache[require.resolve(output)];
    fs.unlinkSync(output);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
