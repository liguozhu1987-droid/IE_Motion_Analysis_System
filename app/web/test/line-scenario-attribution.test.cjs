const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const TOKENS_PATH = path.join(__dirname, '..', 'src', 'styles', 'tokens.css');
const CSS_PATH = path.join(__dirname, '..', 'src', 'styles', 'line-scenario-comparison.css');

function markup() {
  return `<!doctype html><html><head><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body { font: 12px Arial, sans-serif; }
    .lsc-page { max-width: 1180px; margin: 0 auto; }
  </style></head><body><section class="lsc-page">
    <section class="lsc-station-table-card">
      <div class="lsc-table-wrap" role="region" aria-label="措施归因表">
        <table class="lsc-station-table">
          <thead><tr><th>工位</th><th>措施</th></tr></thead>
          <tbody><tr>
            <th scope="row">ST001</th>
            <td>
              <details class="lsc-attribution-editor" open>
                <summary>人工映射 / Case 验证</summary>
                <p class="lsc-attribution-state">已关联复测版 v2 · Case CT 2.5s → 1.8s</p>
                <form class="lsc-attribution-form" aria-label="人工要素映射">
                  <fieldset class="lsc-attribution-group">
                    <legend>映射组 1</legend>
                    <label>改善前要素<select multiple size="3"><option>前版要素 A</option></select></label>
                    <label>改善后要素<select multiple size="3"><option>后版要素 A</option></select></label>
                    <label>变化类型<select><option>修改</option></select></label>
                    <label>原因 / 说明<textarea>治具替代人工扶持</textarea></label>
                    <button type="button" class="btn sm ghost">删除组</button>
                  </fieldset>
                  <div class="lsc-attribution-actions">
                    <button type="button" class="btn sm ghost">新增映射组</button>
                    <button type="submit" class="btn primary sm">保存人工映射 · v2</button>
                  </div>
                </form>
              </details>
            </td>
          </tr></tbody>
        </table>
      </div>
    </section>
  </section></body></html>`;
}

async function main() {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844 });
    await page.setContent(markup());
    await page.addStyleTag({ path: TOKENS_PATH });
    await page.addStyleTag({ path: CSS_PATH });

    const mobile = await page.evaluate(() => {
      const pageWidth = document.documentElement.scrollWidth;
      const viewportWidth = document.documentElement.clientWidth;
      const wrapper = document.querySelector('.lsc-table-wrap');
      const editor = document.querySelector('.lsc-attribution-editor');
      const selects = [...document.querySelectorAll('.lsc-attribution-group select')];
      return {
        pageWidth,
        viewportWidth,
        tableScrollable: wrapper.scrollWidth > wrapper.clientWidth,
        editorWidth: editor.getBoundingClientRect().width,
        controlWidths: selects.map((control) => control.getBoundingClientRect().width),
      };
    });
    assert.ok(mobile.pageWidth <= mobile.viewportWidth, 'attribution editor must not expand the page viewport');
    assert.ok(mobile.tableScrollable, 'wide attribution table remains scrollable inside its wrapper');
    assert.ok(mobile.editorWidth > 0, 'attribution editor is visible on screen');
    assert.ok(mobile.controlWidths.every((width) => width > 0 && width <= mobile.editorWidth), 'controls stay inside the editor');

    await page.emulateMediaType('print');
    const printDisplay = await page.$eval('.lsc-attribution-editor', (element) => getComputedStyle(element).display);
    assert.equal(printDisplay, 'none', 'manual attribution editor is omitted from the one-page summary');
    console.log('PASS: attribution editor stays contained at 390px and is omitted from print');
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
