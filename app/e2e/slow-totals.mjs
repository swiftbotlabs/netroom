// The result shows before the page has read and stored the totals. Until then "Settle without" is switched off, and the page has to
// say so. The local chain is too quick to see it, so this holds the storing back for ten seconds.  node e2e/slow-totals.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { toFunctionSelector } from 'viem';
const { chromium } = createRequire(import.meta.url)('playwright');

const base = process.env.APP_URL ?? 'http://localhost:5173';
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
const storing = toFunctionSelector('recordTotals(uint256,bool,uint64,uint64,bytes)').slice(2);
await page.route('http://127.0.0.1:8545/**', async (route) => {
  const body = route.request().postData() ?? '';
  if (body.includes('eth_sendRawTransaction') && body.includes(storing)) await new Promise((done) => setTimeout(done, 10_000));
  await route.continue();
});
const press = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: 40_000 });

await page.goto(`${base}/practice`);
await press("Start with a firm that can't pay");
await press('Encrypt and submit');
await press('Agree and pay in');
await press('Settle everything');
await page.getByText('Dune Retail could not pay, so everyone got their money back').waitFor({ timeout: 40_000 });
const without = page.getByRole('button', { name: 'Settle without Dune Retail' });
assert.ok(await without.isDisabled(), 'the button is switched off while the totals are stored');
await page.getByText('You can go on in a moment.').waitFor({ timeout: 2_000 });
const look = () => without.evaluate((b) => getComputedStyle(b).backgroundColor);
const off = await look();
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/slow-totals.png` });
await page.getByText('Nobody has to enter anything again.').waitFor({ timeout: 30_000 });
assert.ok(await without.isEnabled());
assert.notEqual(await look(), off, 'a button that is switched off has to look different');
await without.click();
await page.getByText('Second try, one firm fewer').waitFor({ timeout: 40_000 });
console.log('ok: the page says why the button is off, and it works afterwards');
await browser.close();
process.exit(0);
