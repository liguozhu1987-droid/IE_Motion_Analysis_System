const assert = require('node:assert/strict');
const path = require('node:path');

const validationPath = path.resolve(__dirname, '..', 'dist', 'src', 'modules', 'elements', 'validation.js');
const { validateElementsForOperationMode, validateSubmission } = require(validationPath);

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
assert(validate({
  ...baseElement,
  type: '机器自动',
}).errors.some((issue) => issue.message.includes('必须使用设备作业主体')));

const completeMachineAction = {
  ...baseElement,
  machine_enabled: true,
  machine_desc: '设备自动压合',
  machine_start_ms: 1200,
  machine_end_ms: 2800,
};
assert.deepEqual(validate(completeMachineAction).errors, []);

const pureMachineAction = {
  ...baseElement,
  actor_kind: 'machine',
  hand: 'B',
  type: '机器自动',
  desc: '设备自动压合',
  va_class: 'NVA',
  rating: undefined,
  allowance: undefined,
};
assert.deepEqual(validate(pureMachineAction).errors, [], 'pure machine work does not require personnel rating or allowance');
for (const va_class of ['VA', 'RNVA', 'NVA']) {
  assert.deepEqual(
    validate({ ...pureMachineAction, va_class }).errors,
    [],
    `machine work accepts the explicit ${va_class} classification`,
  );
}
assert.deepEqual(validateElementsForOperationMode([baseElement], 'person_only'), []);
assert.deepEqual(validateElementsForOperationMode([completeMachineAction], 'human_machine'), []);
assert(validateElementsForOperationMode([completeMachineAction], 'person_only')
  .some((issue) => issue.message.includes('纯人工工位不能记录设备自主运行区间')));
assert(validateElementsForOperationMode([baseElement], 'machine_only')
  .some((issue) => issue.message.includes('纯设备工位只允许设备主体动作')));
assert.deepEqual(validateElementsForOperationMode([pureMachineAction], 'machine_only'), []);
const machineWithPersonType = validate({
  ...pureMachineAction,
  type: '拿取',
});
assert(machineWithPersonType.errors.some((issue) => issue.message.includes('仅允许类型“机器自动”')));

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
