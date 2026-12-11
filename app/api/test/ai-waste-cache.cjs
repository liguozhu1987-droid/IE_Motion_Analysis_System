require('reflect-metadata');
const assert = require('node:assert/strict');
const { HEADERS_METADATA } = require('@nestjs/common/constants');
const { AiWasteStationController } = require('../dist/src/modules/ai-waste/ai-waste.controller.js');

for (const methodName of ['latest', 'items']) {
  const headers = Reflect.getMetadata(HEADERS_METADATA, AiWasteStationController.prototype[methodName]) ?? [];
  assert.ok(
    headers.some(({ name, value }) => name.toLowerCase() === 'cache-control' && value === 'no-store'),
    `${methodName} must not cache issue state responses`,
  );
}

console.log('AI waste state cache policy: PASS');
