const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const TOKENS_PATH = path.join(__dirname, '..', 'src', 'styles', 'tokens.css');
const CSS_PATH = path.join(__dirname, '..', 'src', 'styles', 'line-scenario-comparison.css');

function reportMarkup(stationCount) {
  const chartColumns = Array.from({ length: stationCount }, (_, index) => `
    <div class="lsc-chart-column">
      <strong class="lsc-chart-value">66.3s</strong>
      <div class="lsc-column-track">
        <div class="lsc-column is-reused${index > 0 ? ' has-gap' : ''}" style="height:82.9%">
          <div class="lsc-column-actual" style="height:${index > 0 ? 60 : 100}%">
            <span class="lsc-column-part lsc-va" style="height:60%"></span>
            <span class="lsc-column-part lsc-rnva" style="height:25%"></span>
            <span class="lsc-column-part lsc-nva" style="height:15%"></span>
          </div>
          ${index > 0 ? '<span class="lsc-column-gap" style="height:40%"></span>' : ''}
        </div>
      </div>
      <span class="lsc-chart-labels"><span class="lsc-chart-station">ST${String(index + 1).padStart(3, '0')}</span><span class="lsc-reuse-mark">沿用</span></span>
    </div>`).join('');
  const stationRows = Array.from({ length: stationCount }, (_, index) => `
    <tr>
      <th scope="row"><span class="mono">ST${String(index + 1).padStart(3, '0')}</span><small>Assembly station ${index + 1}</small></th>
      <td><span class="lsc-state reused">沿用基线</span></td><td>v1 → v1</td>
      <td class="num">66.3s</td><td class="num">66.3s</td><td class="num">+0.0s</td>
      <td class="num">40.0s → 40.0s</td><td class="num">16.0s → 16.0s</td><td class="num">10.3s → 10.3s</td>
      <td>15 循环 / 0 异常</td><td><span class="lsc-measure-print">共1项：待0 采1 拒0 忽0 验0</span></td>
    </tr>`).join('');

  return `<!doctype html><html><head><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body { font: 12px Arial, sans-serif; }
    .lsc-state { display: inline-flex; }
    .mono { font-family: monospace; }
  </style></head><body>
    <section class="lsc-page">
      <header class="lsc-page-head"><div><p class="lsc-eyebrow">Improvement comparison</p><h1>Assembly line scenario</h1><p class="lsc-context">Task 2026-001 · Line L01 · Manual</p></div></header>
      <p class="lsc-scope-note">Baseline uses the task-locked version. Retested stations use selected revisions; unchanged stations reuse baseline.</p>
      <section class="lsc-kpis">${Array.from({ length: 4 }, (_, index) => `<article class="lsc-summary-card"><span>Metric ${index + 1}</span><strong>Before → After</strong><b>+2.0</b></article>`).join('')}</section>
      <section class="lsc-composition">
        <div class="lsc-section-head"><div><h2>Station workload</h2><p>Common CT scale; VA / RNVA / NVA</p></div></div>
        <div class="lsc-charts">${['Before', 'After'].map((side) => `
          <figure class="lsc-chart-panel"><figcaption><strong>${side}</strong><span>Bottleneck ST001 66.3s</span></figcaption><div class="lsc-chart-plot"><div class="lsc-chart-y-axis"><span>80s</span><span>40s</span><span>0s</span></div><div class="lsc-chart-columns"><div class="lsc-chart-scale"><div class="lsc-bottleneck-line" style="bottom:82.9%"><span>瓶颈 66.3s</span></div></div>${chartColumns}</div></div></figure>`).join('')}
        </div>
      </section>
      <section class="lsc-station-table-card">
        <div class="lsc-section-head"><div><h2>Station comparison</h2><p>Station net ΔCT is authoritative.</p></div></div>
        <div class="lsc-table-wrap"><table class="lsc-station-table"><caption>Line L01 station data</caption>
          <thead><tr>${Array.from({ length: 11 }, (_, index) => `<th scope="col">${index + 1}</th>`).join('')}</tr></thead>
          <tbody>${stationRows}</tbody>
        </table></div>
      </section>
      <footer class="lsc-report-note"><strong>Method</strong><span>Balance rate = total station CT / (station count × bottleneck CT). Reused baseline data is not a retest.</span></footer>
    </section>
  </body></html>`;
}

async function main() {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox'],
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.setContent(reportMarkup(16));
    await page.addStyleTag({ path: TOKENS_PATH });
    await page.addStyleTag({ path: CSS_PATH });

    const measureBottleneckAlignment = () => page.evaluate(() => {
      const line = document.querySelector('.lsc-bottleneck-line').getBoundingClientRect();
      const column = document.querySelector('.lsc-column:not(.has-gap)').getBoundingClientRect();
      return { lineCenter: line.top + line.height / 2, columnTop: column.top };
    });

    await page.setViewport({ width: 1440, height: 900 });
    const wideAlignment = await measureBottleneckAlignment();
    assert.ok(
      Math.abs(wideAlignment.columnTop - wideAlignment.lineCenter) <= 1,
      `bottleneck line aligns with the column top at wide viewports (column ${wideAlignment.columnTop}, line ${wideAlignment.lineCenter})`,
    );

    await page.setViewport({ width: 390, height: 844 });
    const screenLayout = await page.evaluate(() => ({
      viewportWidth: document.documentElement.clientWidth,
      pageWidth: document.documentElement.scrollWidth,
      tableWidth: document.querySelector('.lsc-station-table').scrollWidth,
      tableViewportWidth: document.querySelector('.lsc-table-wrap').clientWidth,
      chartColumnHeight: document.querySelector('.lsc-column').getBoundingClientRect().height,
      chartColumnDirection: getComputedStyle(document.querySelector('.lsc-column')).flexDirection,
      chartColumnParts: document.querySelector('.lsc-column').querySelectorAll('.lsc-column-part').length,
      bottleneckColumnTop: document.querySelector('.lsc-column:not(.has-gap)').getBoundingClientRect().top,
      chartGapHeight: document.querySelector('.lsc-column.has-gap .lsc-column-gap').getBoundingClientRect().height,
      chartGapTop: document.querySelector('.lsc-column.has-gap .lsc-column-gap').getBoundingClientRect().top,
      bottleneckLine: document.querySelector('.lsc-bottleneck-line').getBoundingClientRect().height,
      bottleneckLineBottom: getComputedStyle(document.querySelector('.lsc-bottleneck-line')).bottom,
      bottleneckLineCenter: document.querySelector('.lsc-bottleneck-line').getBoundingClientRect().top
        + document.querySelector('.lsc-bottleneck-line').getBoundingClientRect().height / 2,
    }));
    assert.ok(screenLayout.pageWidth <= screenLayout.viewportWidth, 'table should not overflow the page viewport');
    assert.ok(screenLayout.tableWidth > screenLayout.tableViewportWidth, 'table remains scrollable inside its wrapper');
    assert.ok(screenLayout.chartColumnHeight > 0, 'workload chart renders vertical columns');
    assert.equal(screenLayout.chartColumnDirection, 'column-reverse', 'workload segments stack from bottom to top');
    assert.equal(screenLayout.chartColumnParts, 3, 'each column includes VA, RNVA and NVA segments');
    assert.ok(
      Math.abs(screenLayout.bottleneckColumnTop - screenLayout.bottleneckLineCenter) <= 1,
      'bottleneck column top aligns with the bottleneck line',
    );
    assert.ok(screenLayout.chartGapHeight > 0, 'non-bottleneck columns include a compensation segment');
    assert.ok(
      Math.abs(screenLayout.chartGapTop - screenLayout.bottleneckLineCenter) <= 1,
      'compensation top aligns with the bottleneck line',
    );
    assert.ok(screenLayout.bottleneckLine >= 2, 'bottleneck reference line is visible');
    assert.ok(parseFloat(screenLayout.bottleneckLineBottom) > 0, 'bottleneck line follows the CT scale');

    await page.setViewport({ width: 1123, height: 794 });
    await page.emulateMediaType('print');
    const printLayout = await page.evaluate(() => {
      const height = (selector) => document.querySelector(selector).getBoundingClientRect().height;
      return {
        total: height('.lsc-page'),
        sections: ['.lsc-page-head', '.lsc-scope-note', '.lsc-kpis', '.lsc-composition', '.lsc-station-table-card', '.lsc-report-note']
          .map((selector) => [selector, height(selector)]),
      };
    });
    const pdf = await page.pdf({ format: 'A4', landscape: true, printBackground: true, preferCSSPageSize: true });
    const pdfText = Buffer.from(pdf).toString('latin1');
    const pageCount = Number(pdfText.match(/\/Count\s+(\d+)/)?.[1] ?? 0);
    assert.equal(pageCount, 1, `expected a single-page A4 landscape summary, got ${pageCount} pages (${(printLayout.total * 25.4 / 96).toFixed(1)}mm; ${JSON.stringify(printLayout.sections)})`);
    console.log('PASS: 16-station report prints on one A4 landscape page and the screen table stays contained');
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
