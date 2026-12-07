const assert = require('node:assert/strict');
const path = require('node:path');
const { RulesController } = require('../dist/src/core/rules/rules.controller');
const { RulesService } = require('../dist/src/core/rules/rules.service');

const policyRow = (version, minCycles, highCvMinCycles, isActive) => ({
  code: 'cycle_sample_policy',
  version,
  content: JSON.stringify({
    rv: version,
    min_cycles: minCycles,
    cv_threshold: 0.15,
    high_cv_min_cycles: highCvMinCycles,
    cv_method: 'sample_std_dev_over_mean',
    allow_override: true,
    override_authority: 'task_owner_or_admin',
  }),
  is_active: isActive,
});

async function main() {
  let rows = [policyRow('CS1.0', 15, 25, 1)];
  let failRead = false;
  const repository = {
    find: async ({ where }) => {
      if (failRead) throw new Error('test database unavailable');
      return rows.filter((row) => row.is_active === where.is_active);
    },
  };
  const dataSource = { getRepository: () => repository };
  const service = new RulesService(dataSource, {
    rulesDir: path.resolve(__dirname, '../../config/rules'),
  });
  const controller = new RulesController(service);

  try {
    await service.onModuleInit();
    assert.equal((await controller.snapshot()).cycle_sample_policy.version, 'CS1.0');

    rows = [
      policyRow('CS1.0', 15, 25, 0),
      policyRow('CS1.2', 3, 3, 1),
    ];
    const snapshot = await controller.snapshot();
    const active = await controller.content('cycle_sample_policy');
    assert.equal(snapshot.cycle_sample_policy.version, 'CS1.2');
    assert.equal(active.version, 'CS1.2');
    assert.equal(active.content.min_cycles, 3);
    assert.equal(active.content.high_cv_min_cycles, 3);

    rows = [
      policyRow('CS1.2', 3, 3, 0),
      policyRow('CS1.3', 4, 4, 1),
    ];
    const deadline = Date.now() + 7_000;
    while (service.getActive('cycle_sample_policy').version !== 'CS1.3' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(service.getActive('cycle_sample_policy').version, 'CS1.3');

    failRead = true;
    await assert.rejects(controller.snapshot(), /test database unavailable/);
    assert.equal(service.getActive('cycle_sample_policy').version, 'CS1.3');

    failRead = false;
    rows.push(policyRow('CS1.4', 5, 5, 1));
    await assert.rejects(controller.content('cycle_sample_policy'), /多个活动版本/);
    assert.equal(service.getActive('cycle_sample_policy').version, 'CS1.3');
  } finally {
    service.onModuleDestroy();
  }

  console.log('rules cache coherence tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
