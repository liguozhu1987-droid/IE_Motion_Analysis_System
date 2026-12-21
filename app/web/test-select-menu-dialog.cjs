const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function main() {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: __dirname,
    configFile: path.join(__dirname, 'vite.config.ts'),
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'error',
  });
  let browser;

  try {
    await server.listen();
    const address = server.httpServer.address();
    assert.ok(address && typeof address === 'object', 'Vite test server did not start');

    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: 'new',
      args: ['--no-sandbox'],
    });
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto(`http://127.0.0.1:${address.port}/test/fixtures/select-menu-dialog.html`, {
      waitUntil: 'networkidle0',
      timeout: 30000,
    });
    await page.waitForFunction(() => document.querySelector('#task-create-dialog')?.matches(':modal'));
    await page.click('[aria-label="活动产线"]');
    await page.waitForSelector('.sm-menu');

    const menuParentId = await page.$eval('.sm-menu', (menu) => menu.parentElement?.id);
    assert.equal(menuParentId, 'task-create-dialog', 'SelectMenu should portal into the open native dialog');

    await page.click('.sm-option:nth-child(2)');
    await page.waitForFunction(() =>
      document.querySelector('.sm-trigger .sm-value')?.textContent === '第二装配线');
    assert.equal(await page.$('.sm-menu'), null, 'menu should close after selecting an option');

    await page.$eval('#task-create-dialog', (dialog) => dialog.close());
    await page.click('[aria-label="全屏内活动产线"]');
    await page.waitForSelector('.sm-menu');
    const normalMenuInBody = await page.$eval(
      '.sm-menu',
      (menu) => menu.parentElement === document.body,
    );
    assert.ok(normalMenuInBody, 'SelectMenu should remain body-mounted outside top-layer contexts');
    await page.click('.sm-option');
    assert.equal(await page.$('.sm-menu'), null, 'normal-page menu should close after selection');

    await page.click('#fixture-code-filter-trigger');
    await page.waitForFunction(() => {
      const popover = document.querySelector('#fixture-code-filter-popover');
      return Boolean(popover) && popover instanceof HTMLElement && getComputedStyle(popover).visibility === 'visible';
    });
    await page.click('#fixture-code-filter-popover-option-0');
    await page.waitForFunction(() =>
      document.querySelector('#fixture-code-filter-popover [role="status"]')?.textContent.includes('已选 1 项'));
    assert.equal(
      await page.$$eval('#filtered-code-rows li', (rows) => rows.length),
      2,
      'one Code selection should filter to matching rows',
    );
    const filterPopoverStaysOpen = await page.$eval(
      '#fixture-code-filter-popover',
      (popover) => popover instanceof HTMLElement && getComputedStyle(popover).visibility === 'visible',
    );
    assert.ok(filterPopoverStaysOpen, 'multi-select filter should stay open while options are checked');
    await page.click('#fixture-code-filter-popover-option-1');
    await page.waitForFunction(() =>
      document.querySelector('#fixture-code-filter-popover [role="status"]')?.textContent.includes('已选 2 项'));
    assert.equal(await page.$$eval('#filtered-code-rows li', (rows) => rows.length), 3);
    await page.click('#fixture-code-filter-popover button');
    await page.waitForFunction(() =>
      document.querySelector('#fixture-code-filter-popover [role="status"]')?.textContent.includes('全部显示'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#fixture-code-filter-popover'));

    await page.setViewport({ width: 375, height: 812 });
    await page.click('#fixture-code-filter-trigger');
    await page.waitForFunction(() => {
      const popover = document.querySelector('#fixture-code-filter-popover');
      return Boolean(popover) && popover instanceof HTMLElement && getComputedStyle(popover).visibility === 'visible';
    });
    const narrowFilterBounds = await page.$eval('#fixture-code-filter-popover', (popover) => {
      const { left, right, top, bottom } = popover.getBoundingClientRect();
      return { left, right, top, bottom };
    });
    assert.ok(
      narrowFilterBounds.left >= 0
        && narrowFilterBounds.right <= 375
        && narrowFilterBounds.top >= 0
        && narrowFilterBounds.bottom <= 812,
      `column filter should fit the narrow viewport: ${JSON.stringify(narrowFilterBounds)}`,
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#fixture-code-filter-popover'));

    await page.click('#open-action-popover');
    await page.waitForFunction(() => document.querySelector('#test-action-popover')?.matches(':popover-open'));
    await page.click('[aria-label="弹层内选择"]');
    await page.waitForSelector('#test-action-popover .sm-menu');
    const popoverMenuParent = await page.$eval(
      '#test-action-popover .sm-menu',
      (menu) => menu.parentElement?.id,
    );
    assert.equal(popoverMenuParent, 'test-action-popover', 'SelectMenu should portal into an open popover');
    await page.click('#test-action-popover .sm-option:nth-child(2)');
    await page.waitForFunction(() =>
      document.querySelector('#test-action-popover .sm-value')?.textContent === '第二装配线');
    const actionPopoverRemainsOpen = await page.$eval(
      '#test-action-popover',
      (popover) => popover.matches(':popover-open'),
    );
    assert.ok(actionPopoverRemainsOpen, 'selecting an option should not light-dismiss its parent popover');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#test-action-popover')?.matches(':popover-open'));
    await page.setViewport({ width: 375, height: 812 });
    await page.click('#open-action-popover');
    await page.waitForFunction(() => document.querySelector('#test-action-popover')?.matches(':popover-open'));
    const narrowDrawerBounds = await page.$eval('#test-action-popover', (popover) => {
      const { left, right, top, bottom } = popover.getBoundingClientRect();
      return { left, right, top, bottom };
    });
    assert.ok(
      narrowDrawerBounds.left >= 0
        && narrowDrawerBounds.right <= 375
        && narrowDrawerBounds.top >= 0
        && narrowDrawerBounds.bottom <= 812,
      `action drawer should fit the narrow viewport: ${JSON.stringify(narrowDrawerBounds)}`,
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#test-action-popover')?.matches(':popover-open'));

    await page.click('#enter-fullscreen');
    await page.waitForFunction(() => document.fullscreenElement?.id === 'fullscreen-host');
    await page.click('[aria-label="全屏内活动产线"]');
    await page.waitForSelector('#fullscreen-host .sm-menu');
    const fullscreenMenuParent = await page.$eval(
      '#fullscreen-host .sm-menu',
      (menu) => menu.parentElement?.id,
    );
    assert.equal(fullscreenMenuParent, 'fullscreen-host', 'SelectMenu should portal into the fullscreen element');

    await page.click('#fullscreen-host .sm-option:nth-child(2)');
    await page.waitForFunction(() =>
      document.querySelector('#fullscreen-host .sm-value')?.textContent === '第二装配线');
    assert.equal(await page.$('.sm-menu'), null, 'fullscreen menu should close after selecting an option');
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForFunction(() => document.fullscreenElement === null);

    assert.deepEqual(pageErrors, [], 'browser should not report JavaScript errors');

    console.log('PASS: column filter overlay and SelectMenu popovers work across dialog, fullscreen, popover and narrow viewports');
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
