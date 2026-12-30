// Plays the practice run in a real browser: against the local chain (start it, deploy and run the dev server first), or
// against a live site with APP_URL=https://...  PHONE=1 uses a phone screen. SHOTS=<folder> saves screenshots.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const base = process.env.APP_URL ?? 'http://localhost:5173';
const shots = process.env.SHOTS;
const phone = process.env.PHONE === '1';
// The local chain answers at once. The real one needs time for the encryption proof, the blocks and Zama's network.
const patience = base.includes('localhost') ? 25_000 : 120_000;
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(`console: ${m.text()}`));
let n = 0;
const shot = async (name) => shots && page.screenshot({ path: `${shots}/${phone ? 'phone' : 'desk'}-${String(++n).padStart(2, '0')}-${name}.png`, fullPage: true });
const click = (name) => page.getByRole('button', { name, exact: true }).click({ timeout: patience });
const see = (text) => page.getByText(text).first().waitFor({ timeout: patience });

try {
  const start = Date.now();
  await page.goto(`${base}/practice`);
  await shot('intro');
  await click('Start');
  await see('What do you owe each firm?');
  await shot('enter');
  await click('Encrypt and submit');
  await see('Dune Retail owes you');
  await see(/You will (receive|pay)/);
  await shot('review');
  await click('Agree and pay in');
  await page.getByRole('button', { name: 'Settle everything' }).waitFor({ timeout: patience });
  await click('What everyone else sees');
  await shot('others');
  await click('What you see');
  await click('Settle everything');
  await see(/of debt, settled with/);
  await page.waitForTimeout(1800);
  await shot('settled');
  console.log(`settled room ok in ${((Date.now() - start) / 1000).toFixed(1)} s`);

  await click("Now with a firm that can't pay");
  await see('What do you owe each firm?');
  await click('Encrypt and submit');
  await see(/You will (receive|pay)/);
  await click('Agree and pay in');
  await click('Settle everything');
  await see('Dune Retail could not pay, so everyone got their money back');
  await shot('refunded');
  await click('Settle without Dune Retail');
  await see('Second try, one firm fewer');
  await click('Agree and pay in');
  await click('Settle everything');
  await see(/of debt, settled with/);
  await page.waitForTimeout(1500);
  await shot('second-try');
  console.log('refund and second try ok');
} catch (error) {
  await shot('failure');
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (errors.length) {
    console.error(errors.slice(0, 10).join('\n'));
    process.exitCode = 1;
  }
  await browser.close();
}
