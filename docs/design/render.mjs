/* global document */
// Renders every mockup in light and dark at 1440x900 to <dir>/shots/<page>-<theme>.png.
// Runs in mcr.microsoft.com/playwright:v1.65.2-noble, see README.md ("Rebuild").
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(process.argv[2] || '.');
const dirs = ['A-praezise', 'B-struktur', 'C-klar'];
const pages = ['spec', 'decision', 'plan'];
const browser = await chromium.launch();
for (const d of dirs) {
  mkdirSync(path.join(root, d, 'shots'), { recursive: true });
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: theme,
      deviceScaleFactor: 1,
    });
    const page = await ctx.newPage();
    for (const p of pages) {
      await page.goto(pathToFileURL(path.join(root, d, `${p}.html`)).href);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(root, d, 'shots', `${p}-${theme}.png`) });
      console.log(d, p, theme);
    }
    await ctx.close();
  }
}
await browser.close();
