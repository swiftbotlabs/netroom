// Plays the first minute and "Try to read their books" in a real browser.
//   APP_URL=https://netroom.swiftbotlab.workers.dev node e2e/break-in.mjs live     against Zama's real network; it only reads
//   node e2e/break-in.mjs inside                                                  on the local chain, as a member of a room
// Zama's network does not know the local chain. So `inside` answers in its place, with the words of its real answers, and
// checks which values the page asks for and what it makes of the answer. SHOTS=<folder> saves pictures, PHONE=1 uses a phone.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const part = process.argv[2] ?? 'inside';
const base = process.env.APP_URL ?? 'http://localhost:5173';
const phone = process.env.PHONE === '1';
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await (await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
// A refusal comes back as HTTP 400, which the browser logs. That one is wanted.
page.on('console', (m) => m.type() === 'error' && !/status of 400/.test(m.text()) && errors.push(m.text()));
const began = Date.now();
const ok = (text) => console.log(`ok, ${((Date.now() - began) / 1000).toFixed(1)} s: ${text}`);
const press = (label) => page.getByRole('button', { name: label, exact: true }).click({ timeout: 25_000 });
const outcome = async (way, tone) => {
  const box = page.locator(`.outcome[data-way=${way}]`);
  await box.waitFor({ timeout: 60_000 });
  const text = await box.locator('strong').innerText();
  assert.equal(await box.getAttribute('data-tone'), tone, `${way}: ${text}`);
  return text;
};
let n = 0;
const shot = async (name) => {
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, `${name}: the page scrolls sideways`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${phone ? 'phone' : 'desk'}-${++n}-${name}.png`, fullPage: true });
};
const cells = (kind, book = '') => page.locator(`${book} .cell.${kind}`).count();

if (part === 'live') {
  await page.goto(base);
  await page.getByRole('slider').fill('30000');
  await shot('guess');
  await press("That's my guess");
  await page.getByText('4,528 is enough. You said 30,000.').waitFor();
  await page.waitForTimeout(1_800);
  await shot('answer');
  await press('No. Let me read them');
  await press('Ask for all 20');
  ok(`home, as anyone: ${await outcome('anyone', 'refused')}`);
  assert.equal(await cells('refused'), 20);
  await page.waitForTimeout(800);
  await shot('refused');
  await press('Ask for the totals instead');
  const totals = await outcome('published', 'opened');
  assert.match(totals, /38,547 owed, 4,528 paid/);
  await page.getByText('has just checked the signatures').waitFor();
  ok(`home, the totals: ${totals}`);
  await shot('totals');
  await press("Try a stranger's key");
  ok(`home, with a stranger's key: ${await outcome('stranger', 'refused')}`);

  await page.goto(`${base}/break-in`);
  const twin = page.getByRole('button', { name: 'Send the bot' });
  const button = twin.or(page.getByRole('button', { name: 'Ask for all 20 debts' }));
  await button.click({ timeout: 25_000 });
  ok(`break in, as anyone: ${await outcome('anyone', 'refused')}`);
  if (await page.locator('[data-book=open]').count()) {
    await page.getByText('20 read').waitFor({ timeout: 25_000 });
    assert.equal(await cells('read', '[data-book=open]'), 20);
    await page.locator('[data-book=open]').getByText('6,900', { exact: true }).waitFor();
    ok('the ordinary contract gave up all 20');
  } else console.log('--  the ordinary contract is not deployed yet, so it was not compared');
  await press("Ask with a stranger's key");
  ok(`break in, with a stranger's key: ${await outcome('stranger', 'refused')}`);
  await press('Ask for the totals');
  ok(`break in, the totals: ${await outcome('published', 'opened')}`);
  await page.getByRole('link', { name: 'Get a seat' }).waitFor();
  await page.waitForTimeout(800);
  await shot('break-in');
} else {
  await page.goto(`${base}/practice`);
  await press('Start');
  await press('Encrypt and submit');
  await page.getByText(/You will (receive|pay)/).first().waitFor({ timeout: 25_000 });
  await press('Agree and pay in');
  await press('Settle everything');
  await page.getByRole('link', { name: "Try to read the others' debts" }).click({ timeout: 40_000 });
  await page.getByRole('button', { name: 'Ask with my own key' }).waitFor({ timeout: 25_000 });
  ok('a member finds its way in from the practice room');

  // The first row and the first column are the visitor's own lines.
  const own = new Set(await page.locator('[data-book=sealed] tbody tr').evaluateAll((rows) => rows.flatMap((row, from) => [...row.querySelectorAll('td')].flatMap((td, to) => (from !== to && (from === 0 || to === 0) ? [td.querySelector('.cell').title] : [])))));
  assert.equal(own.size, 8);
  let asked;
  let down = false;
  await page.route('https://relayer.testnet.zama.org/**', async (route) => {
    if (down) return route.abort();
    const request = route.request();
    const reply = (status, body) => route.fulfill({ status, json: body, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    if (request.method() === 'OPTIONS') return reply(200, {});
    if (request.method() === 'POST') {
      asked = request.postDataJSON();
      return reply(202, { status: 'queued', result: { jobId: 'local' } });
    }
    const handles = asked.ciphertextHandles ?? asked.handleContractPairs.map((pair) => pair.handle);
    const refused = asked.userAddress ? handles.filter((handle) => !own.has(handle)) : handles;
    const list = refused.map((handle) => `handle=${handle} check=isAllowed`).join(', ');
    return reply(400, { status: 'failed', error: { label: 'not_allowed_on_host_acl', message: `Not allowed on host ACL: ACL check failed for ${refused.length} handle(s): ${list}` } });
  });

  await press('Ask with my own key');
  const text = await outcome('member', 'refused');
  assert.equal(text, 'Refused: 12 debts between other firms');
  assert.equal(asked.handleContractPairs.length, 20);
  assert.equal(await cells('allowed', '[data-book=sealed]'), 8);
  assert.equal(await cells('refused', '[data-book=sealed]'), 12);
  await page.getByText('The other 8 are lines about you').waitFor();
  ok(`from inside: ${text}`);
  await page.waitForTimeout(800);
  await shot('inside');

  if (await page.getByRole('button', { name: 'Send the bot' }).count()) {
    await press('Send the bot');
    await page.getByText('20 read').waitFor({ timeout: 25_000 });
    assert.equal(await cells('read', '[data-book=open]'), 20);
    await outcome('anyone', 'refused');
    await page.waitForTimeout(800);
    await shot('both-books');
    ok('the ordinary contract gave up all 20, the room none');
  }
  down = true;
  await press("Ask with a stranger's key");
  await outcome('stranger', 'unclear');
  assert.equal(await cells('refused', '[data-book=sealed]'), 0, 'a network that is down must not look like a refusal');
  ok('a network that is down proves nothing, and the page says so');
}
if (part !== 'live') errors.splice(0, errors.length, ...errors.filter((e) => !/ERR_FAILED/.test(e)));
assert.deepEqual(errors, []);
await browser.close();
console.log('all good');
process.exit(0);
