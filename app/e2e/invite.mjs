// Three firms who don't know each other's addresses: one makes a link, two open it (one of them on a phone), take a seat,
// and are brought into the room when it opens. Then they settle. Also a broken link, a link without its key, and a
// firm that is removed. Then two people with a practice firm in the third seat. PART=1 or 2 runs one of them. Needs the site with its Worker, because that keeps the table: `npm run dev` in ../worker.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const base = process.env.APP_URL ?? 'http://127.0.0.1:8787';
const shots = process.env.SHOTS;
const DESK = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844 };
const PATIENCE = base.startsWith('https') ? 150_000 : 60_000; // A real chain and Zama's network take longer.
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox'] } : {});
const errors = [];
const started = Date.now();
const say = (text) => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(5)} s  ${text}`);
const check = (what, ok) => {
  if (!ok) throw new Error(`Not so: ${what}`);
  say(what);
};

async function visitor(label, viewport = DESK) {
  const context = await browser.newContext({ viewport, isMobile: viewport === PHONE, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${label} page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/404/.test(m.text()) && errors.push(`${label} console: ${m.text()}`));
  return { label, page };
}
const shot = async ({ page }, name) => {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (wide > 0) errors.push(`${name}: ${wide} px too wide`);
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
};
const click = ({ page }, name) => page.getByRole('button', { name, exact: true }).click({ timeout: PATIENCE });
/** Waits for the room to open. If the page says what is wrong instead, that is the error, at once. */
const intoRoom = async ({ page }) => {
  const problem = page.locator('.open-form [role=alert]').first();
  const failed = problem.waitFor({ timeout: PATIENCE }).then(async () => {
    throw new Error(`The room did not open: ${(await problem.innerText()).replaceAll('\n', ' ')}`);
  }, () => new Promise(() => {}));
  await Promise.race([page.waitForURL(/\/room\/\d+$/, { timeout: PATIENCE }), failed]);
  say(`the room is ${new URL(page.url()).pathname}`);
};
const see = ({ page }, text) => page.getByText(text).first().waitFor({ timeout: PATIENCE });

async function threeFirms() {
  const [host, phone, desk] = [await visitor('Northside Bakery'), await visitor('Harbour Fish', PHONE), await visitor('Mill & Sons')];
  await host.page.goto(`${base}/rooms`);
  await click(host, 'Open a room');
  await host.page.getByLabel('Your firm').fill(host.label);
  await shot(host, '1-before-link');
  await click(host, 'Make the link');
  const url = (await host.page.getByTestId('invite-url').innerText()).trim();
  check('the link carries its key after the #', /\/join\/[0-9a-f]{32}#[\w-]{22}$/.test(url));
  const sent = [];
  for (const { page } of [host, phone, desk]) page.on('request', (r) => sent.push(r.url() + (r.postData() ?? '')));

  await desk.page.goto(url.slice(0, -5));
  await see(desk, 'A part of this link is missing');
  await desk.page.goto('about:blank');
  await desk.page.goto(url.replace(/.$/, (last) => (last === 'A' ? 'Q' : 'A')));
  await see(desk, 'This link does not work');
  say('a link with a part missing or changed shows nothing');
  await desk.page.goto('about:blank');

  for (const who of [phone, desk]) {
    await who.page.goto(url);
    await see(who, `${host.label} wants to settle debts with you`);
    if (who === phone) await shot(phone, '2-phone-invited');
    await who.page.getByLabel('Your firm').fill(who.label);
    await click(who, 'Take a seat');
    await see(who, 'You have a seat');
    await see(host, who.label);
    say(`${who.label} has a seat, and the host sees it`);
  }
  await shot(phone, '3-phone-seated');
  await shot(host, '4-everyone-here');
  await host.page.reload();
  await see(host, desk.label);
  say('the host still sees everybody after a reload');
  await click(host, `Remove ${desk.label}`);
  await see(host, 'Waiting for one more firm');
  check('with a firm removed the room cannot be opened', await host.page.getByRole('button', { name: 'Open the room', exact: true }).isDisabled());
  await host.page.reload();
  await click(host, 'Open the room with 3 members');
  await intoRoom(host);
  const room = host.page.url();
  await Promise.all([phone, desk].map(({ page }) => page.waitForURL(room, { timeout: PATIENCE })));
  say(`all three are in ${new URL(room).pathname}`);
  for (const who of [phone, desk]) await see(who, host.label);
  await see(phone, desk.label);
  check('no request carried the key', sent.length > 0 && !sent.some((text) => text.includes(url.split('#')[1])));
  check('no request carried a name', !sent.some((text) => /Harbour|Northside|Mill/.test(text)));

  const owes = [['1,000', '0'], ['0', '900'], ['800', '0']]; // host to phone, phone to desk, desk to host
  for (const [i, who] of [host, phone, desk].entries()) {
    const boxes = who.page.locator('.owe-row input');
    await boxes.first().waitFor({ timeout: PATIENCE });
    for (const n of [0, 1]) await boxes.nth(n).fill(owes[i][n]);
    await click(who, 'Encrypt and submit');
    await boxes.first().waitFor({ state: 'detached', timeout: PATIENCE });
    say(`${who.label} entered its debts`);
  }
  await see(phone, 'You will receive');
  await shot(phone, '5-phone-ready');
  for (const who of [host, phone, desk]) {
    await click(who, 'Get 10,000 test cUSDC');
    await click(who, 'Agree and pay in');
    await who.page.getByRole('button', { name: 'Agree and pay in' }).waitFor({ state: 'detached', timeout: PATIENCE });
  }
  await click(phone, 'Settle everything');
  await Promise.all([host, phone, desk].map((who) => see(who, 'Every debt in the room is settled')));
  await shot(phone, '6-phone-settled');
  say('settled');
}

async function twoPeople() {
  const [host, phone] = [await visitor('Northside Bakery'), await visitor('Harbour Fish', PHONE)];
  await host.page.goto(`${base}/rooms`);
  await click(host, 'Open a room');
  await host.page.getByLabel('Your firm').fill(host.label);
  await click(host, 'Make the link');
  await phone.page.goto((await host.page.getByTestId('invite-url').innerText()).trim());
  await phone.page.getByLabel('Your firm').fill(phone.label);
  await click(phone, 'Take a seat');
  await see(host, phone.label);
  await click(host, 'Add a practice firm');
  await shot(host, '7-two-people');
  await click(host, 'Open the room with 3 members');
  await intoRoom(host);
  await phone.page.waitForURL(host.page.url(), { timeout: PATIENCE });
  for (const who of [host, phone]) {
    const boxes = who.page.locator('.owe-row input');
    await boxes.first().waitFor({ timeout: PATIENCE });
    await boxes.nth(0).fill('700');
    await click(who, 'Encrypt and submit');
    await boxes.first().waitFor({ state: 'detached', timeout: PATIENCE });
  }
  say('both people entered their debts');
  for (const who of [host, phone]) {
    await click(who, 'Get 10,000 test cUSDC');
    await click(who, 'Agree and pay in');
    await who.page.getByRole('button', { name: 'Agree and pay in' }).waitFor({ state: 'detached', timeout: PATIENCE });
  }
  say('both people paid in');
  await phone.page.getByRole('button', { name: 'Settle everything' }).waitFor({ timeout: PATIENCE });
  say('the practice firm paid in by itself');
  await click(phone, 'Settle everything');
  await Promise.all([host, phone].map((who) => see(who, 'Every debt in the room is settled')));
  await shot(host, '8-two-people-settled');
  say('settled with two people and a practice firm');
}

try {
  if (process.env.PART !== '2') await threeFirms();
  if (process.env.PART !== '1') await twoPeople();
} catch (error) {
  errors.push(error.message);
  for (const [i, context] of browser.contexts().entries()) for (const page of context.pages()) if (shots) await page.screenshot({ path: `${shots}/failed-${i}.png` }).catch(() => {});
}
await browser.close();
if (errors.length) {
  console.error(`\nFailed:\n${errors.join('\n')}`);
  process.exit(1);
}
say('All checks passed');
