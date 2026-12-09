const path = require('path');
const esbuild = require('esbuild');

const built = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../src/sourceLine.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const mod = { exports: {} };
new Function('module', 'exports', built.outputFiles[0].text)(mod, mod.exports);

const { defaultSourceLine } = mod.exports;
const cases = [
  ['manual only', [{ source: 'manual' }], 'manual', 'manual'],
  ['AI only', [{ source: 'ai_assisted' }], 'ai', 'ai_assisted'],
  ['both, current version manual', [{ source: 'manual' }, { source: 'ai_assisted' }], 'manual', 'manual'],
  ['both, current version AI', [{ source: 'manual' }, { source: 'ai_assisted' }], 'ai', 'ai_assisted'],
  ['empty fallback', [], 'manual', 'ai_assisted'],
];

let failures = 0;
for (const [label, elements, versionLine, expected] of cases) {
  const actual = defaultSourceLine(elements, versionLine);
  if (actual === expected) console.log(`  ok  ${label}`);
  else {
    failures += 1;
    console.error(`FAIL  ${label}: expected ${expected}, got ${actual}`);
  }
}
console.log(`\n结果: ${cases.length - failures} 通过 / ${failures} 失败`);
process.exitCode = failures ? 1 : 0;
