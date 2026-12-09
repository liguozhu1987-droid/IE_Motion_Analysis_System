const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');

const output = path.join(__dirname, '.workbench-keyboard.test.cjs');
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/workbench-keyboard.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: output,
  logLevel: 'silent',
});

try {
  const { attachWorkbenchKeyboardHandlers } = require(output);
  const target = new EventTarget();
  const calls = [];
  const handlersRef = {
    current: {
      keydown: () => calls.push('old keydown'),
      keyup: () => calls.push('old keyup'),
    },
  };
  const cleanup = attachWorkbenchKeyboardHandlers(target, handlersRef);

  handlersRef.current = {
    keydown: (event) => calls.push(`new ${event.type}`),
    keyup: (event) => calls.push(`new ${event.type}`),
  };
  target.dispatchEvent(new Event('keydown'));
  target.dispatchEvent(new Event('keyup'));
  assert.deepEqual(calls, ['new keydown', 'new keyup']);

  cleanup();
  target.dispatchEvent(new Event('keydown'));
  target.dispatchEvent(new Event('keyup'));
  assert.deepEqual(calls, ['new keydown', 'new keyup']);
  console.log('Workbench keyboard listeners: PASS');
} finally {
  delete require.cache[require.resolve(output)];
  require('node:fs').unlinkSync(output);
}
