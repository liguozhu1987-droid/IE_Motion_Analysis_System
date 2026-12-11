const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const TOKENS_PATH = path.join(__dirname, '..', 'src', 'styles', 'tokens.css');
const CSS_PATH = path.join(__dirname, '..', 'src', 'styles', 'workbench.css');

async function main() {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox'],
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.setContent(`<!doctype html>
      <html><head><style>
        * { box-sizing: border-box; }
        html, body { height: 100%; margin: 0; }
        body { background: var(--bg); color: var(--ink); font: 12px var(--font-sans); }
        .wb { width: 1440px; height: 760px; }
        .wb-topbar { height: 40px; }
        .wb-screen { min-height: 0; }
        .wb-controls { flex: 0 0 40px; height: 40px; }
        .wb-actionbar { min-height: 36px; }
        *, *::before, *::after { animation: none !important; transition: none !important; }
      </style></head>
      <body><div class="wb">
        <header class="wb-topbar">Workbench header</header>
        <main class="wb-main" id="main">
          <section class="wb-stage">
            <div class="wb-screen" id="screen"><div class="wb-frame"></div></div>
            <div class="wb-controls"></div>
          </section>
          <aside class="wb-inspector" id="inspector">
            <div id="inspector-content"><label class="wb-field"><span>动作描述</span><input value="取件"></label></div>
          </aside>
        </main>
        <section class="wb-tlstrip">
          <div class="wb-tlstrip-head">Timeline / List</div>
          <div class="wb-tlstrip-body" id="panel"><div class="wb-list"><div style="height:900px"></div></div></div>
        </section>
        <footer class="wb-actionbar">Actions</footer>
      </div></body></html>`);
    await page.addStyleTag({ path: TOKENS_PATH });
    await page.addStyleTag({ path: CSS_PATH });

    const measure = () => page.evaluate(() => {
      const rect = (selector) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      return {
        main: rect('#main'),
        screen: rect('#screen'),
        inspector: rect('#inspector'),
        panel: rect('#panel'),
      };
    });
    const assertStable = (before, after, description) => {
      for (const key of ['x', 'y', 'width', 'height']) {
        assert.ok(
          Math.abs(before[key] - after[key]) < 1,
          `${description}: ${key} changed from ${before[key]} to ${after[key]}`,
        );
      }
    };

    const initial = await measure();
    await page.$eval('#panel', (panel) => panel.classList.add('is-list'));
    const listView = await measure();
    assertStable(initial.main, listView.main, 'switching to list should preserve main geometry');
    assertStable(initial.screen, listView.screen, 'switching to list should preserve player geometry');
    assertStable(initial.panel, listView.panel, 'timeline and list should share panel height');

    await page.$eval('#inspector-content', (content) => {
      content.innerHTML = Array.from({ length: 80 }, (_, index) =>
        `<label class="wb-field"><span>动作描述 ${index + 1}</span><textarea>较长的动作说明内容</textarea></label>`,
      ).join('');
    });
    const afterContentGrowth = await measure();
    assertStable(initial.main, afterContentGrowth.main, 'growing inspector content should not resize main');
    assertStable(initial.screen, afterContentGrowth.screen, 'growing inspector content should not resize player');
    assertStable(initial.inspector, afterContentGrowth.inspector, 'inspector should remain in its grid cell');

    if (process.env.WB_LAYOUT_SCREENSHOT) {
      await page.screenshot({ path: process.env.WB_LAYOUT_SCREENSHOT, fullPage: true });
    }

    await page.$eval('#panel', (panel) => panel.remove());
    const afterCollapse = await measure();
    assert.ok(
      afterCollapse.screen.height > afterContentGrowth.screen.height,
      'explicitly collapsing the timeline should still give the player more space',
    );

    console.log('PASS: player geometry stays stable across view switches and inspector growth; collapse still reallocates space');
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
