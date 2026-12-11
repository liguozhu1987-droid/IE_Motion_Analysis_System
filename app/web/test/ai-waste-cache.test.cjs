const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');

globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const built = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/api.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  define: { 'import.meta.env.VITE_API_BASE': '"/api"' },
});
const mod = { exports: {} };
new Function('module', 'exports', built.outputFiles[0].text)(mod, mod.exports);

async function main() {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    await mod.exports.api.aiWaste.latest('ST001', 'manual');
    await mod.exports.api.aiWaste.items('ST001', { origin: 'all', scope: 'latest', source: 'manual' });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.options.cache, 'no-store', `${call.url} must bypass cached state`);
  }
  console.log('AI waste state request cache policy: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
