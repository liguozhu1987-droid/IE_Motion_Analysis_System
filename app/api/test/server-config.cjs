const assert = require('node:assert/strict');
const dotenv = require('dotenv');
const { loadConfig } = require('../dist/src/core/config/configuration.js');

const passwords = [
  'simple-secret',
  'space # hash = equals',
  'single\' and double " quotes',
  'backslash\\and unicode 密码',
];

for (const password of passwords) {
  const encoded = Buffer.from(password, 'utf8').toString('base64');
  assert.equal(dotenv.parse(`DB_PASS_BASE64=${encoded}`).DB_PASS_BASE64, encoded);
  assert.equal(loadConfig({ DB_PASS_BASE64: encoded }).dbPass, password);
}

assert.equal(loadConfig({ DB_PASS: 'plain-secret' }).dbPass, 'plain-secret');
assert.throws(
  () => loadConfig({ DB_PASS_BASE64: 'not valid base64!' }),
  /DB_PASS_BASE64/,
);
console.log(`Server database-password configuration passed (${passwords.length} encoded cases).`);
