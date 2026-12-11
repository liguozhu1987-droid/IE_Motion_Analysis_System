const assert = require('node:assert/strict');
const path = require('node:path');

const validationPath = path.resolve(__dirname, '..', 'dist', 'src', 'modules', 'elements', 'validation.js');
const { validateSubmission } = require(validationPath);

const cycles = [{ cycle_id: 'cycle-1', start_ms: 0, end_ms: 5000 }];
const baseElement = {
  seq: 1,
  start_ms: 1000,
  dur_s: 1,
  hand: 'R',
  type: '拿取',
  desc: '拿取螺钉',
  va_class: 'NVA',
  outlier_flag: 0,
  rating: 1,
  allowance: 0.02,
  cycle_id: 'cycle-1',
};
const bucketOf = (type) => type === '等待' ? 'wait' : 'manual';
const validate = (element) => validateSubmission({
  elements: [element],
  cycles,
  cycle_count: 3,
  cv: 0,
}, {}, undefined, bucketOf);

assert.deepEqual(validate(baseElement).errors, []);

const completeMachineAction = {
  ...baseElement,
  machine_enabled: true,
  machine_desc: '设备自动压合',
  machine_start_ms: 1200,
  machine_end_ms: 2800,
};
assert.deepEqual(validate(completeMachineAction).errors, []);

const missingMachineFields = validate({
  ...baseElement,
  machine_enabled: true,
  machine_desc: '',
  machine_start_ms: 1200,
  machine_end_ms: null,
});
assert(missingMachineFields.errors.some((issue) => issue.message.includes('必须填写设备作业内容')));
assert(missingMachineFields.errors.some((issue) => issue.message.includes('设备运行起止时间无效')));

const disabledWithMachineData = validate({
  ...completeMachineAction,
  machine_enabled: false,
});
assert(disabledWithMachineData.errors.some((issue) => issue.message.includes('设备运行未启用')));

const outOfCycle = validate({
  ...completeMachineAction,
  machine_end_ms: 5100,
});
assert(outOfCycle.errors.some((issue) => issue.message.includes('所属观察循环内')));

const waitingWithoutMode = validate({
  ...baseElement,
  type: '等待',
  desc: '等待设备完成',
});
assert(waitingWithoutMode.errors.some((issue) => issue.message.includes('必须注明人员')));
assert.deepEqual(validate({
  ...baseElement,
  type: '等待',
  desc: '等待设备完成',
  wait_mode: 'free_to_leave',
}).errors, []);

const periodicMachineAction = validate({
  ...completeMachineAction,
  activity_kind: 'periodic',
  cycle_id: undefined,
});
assert(periodicMachineAction.errors.some((issue) => issue.message.includes('周期作业暂不支持')));

console.log('设备运行区间与等待状态校验回归通过');
