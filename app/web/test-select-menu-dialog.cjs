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
    assert.deepEqual(pageErrors, [], 'browser should not report JavaScript errors');

    console.log('PASS: dialog SelectMenu is top-layer mounted and its option is clickable');
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
