// Plays two real rooms with four separate browsers, each with its own guest wallet, against the local chain.
// Room 1: three members, one changes its debts after another has looked, everyone pays in, the room settles.
// Room 2: four members, one cannot pay, everyone is refunded, and the other three settle without it.
// Run the chain, deploy and dev server first. APP_URL, SHOTS (a folder) and PART (1 or 2) are optional.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const base = process.env.APP_URL ?? 'http://localhost:5173';
const shots = process.env.SHOTS;
const DESK = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const PATIENCE = 60_000; // Several browsers encrypt at the same time.

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const errors = [];
const started = Date.now();
const say = (text) => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(5)} s  ${text}`);

async function member(label) {
  const context = await browser.newContext({ viewport: DESK, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${label} page error: ${e.message}`));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(`${label} console: ${m.text()}`));
  await page.goto(`${base}/rooms`);
  await page.getByRole('button', { name: 'Open a room' }).click();
  const address = (await page.getByTestId('own-address').innerText()).trim();
  return { label, page, address };
}

let n = 0;
async function shot(who, name) {
  if (!shots) return;
  const at = `${String(++n).padStart(2, '0')}-${name}`;
  await who.page.evaluate(() => window.scrollTo(0, 0));
  await who.page.waitForTimeout(700);
  await who.page.screenshot({ path: `${shots}/${at}-desk.png`, fullPage: true });
  await who.page.setViewportSize(PHONE);
  await who.page.waitForTimeout(250);
  await who.page.screenshot({ path: `${shots}/${at}-phone.png`, fullPage: true });
  const wide = await who.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (wide > 0) errors.push(`${at}: the page is ${wide} px wider than a phone`);
  await who.page.setViewportSize(DESK);
}

const click = (who, name) => who.page.getByRole('button', { name, exact: true }).click({ timeout: PATIENCE });
const see = (who, text) => who.page.getByText(text).first().waitFor({ timeout: PATIENCE });
const equal = (what, got, want) => {
  if (got !== want) throw new Error(`${what}: expected ${want}, got ${got}`);
  say(`${what} = ${got}`);
};

/** The amount next to a line of text such as "You will receive". */
const amountBy = async (who, text) => {
  const line = who.page.locator('.sum-line', { hasText: text });
  await line.locator('.amount').waitFor({ timeout: PATIENCE });
  return (await line.locator('.amount').innerText()).trim();
};

async function openRoom(opener, others, { publish = false, note = '' } = {}) {
  const { page } = opener;
  await page.goto(`${base}/rooms`);
  await click(opener, 'Type their addresses');
  await page.locator('.room-settings summary').click();
  for (const [i, other] of others.entries()) {
    if (i > 1) await click(opener, 'Add a member');
    await page.getByLabel(`Address of member ${i + 2}`).fill(other.address);
    await page.getByLabel(`Name of member ${i + 2}`).fill(other.label);
  }
  if (note) await page.getByLabel('What this covers').fill(note);
  if (publish) await page.getByLabel('Publish the two totals when it settles').check();
  await shot(opener, `open-${others.length + 1}`);
  await click(opener, `Open the room with ${others.length + 1} members`);
  await page.waitForURL(/\/room\/\d+$/, { timeout: PATIENCE });
  return page.url();
}

/** Fills in what `who` owes. `owes` maps the label of a member to an amount. */
async function enter(who, everyone, owes, button = 'Encrypt and submit') {
  const others = everyone.filter((m) => m !== who);
  const boxes = who.page.locator('.owe-row input');
  await boxes.first().waitFor({ timeout: PATIENCE });
  for (const [i, other] of others.entries()) await boxes.nth(i).fill(owes[other.label] ?? '');
  await click(who, button);
  await boxes.first().waitFor({ state: 'detached', timeout: PATIENCE });
}

async function getMoneyAndPay(who) {
  await click(who, 'Get 10,000 test cUSDC');
  // At least 10,000: a member may have money left from the first room.
  await who.page.locator('.cash-line .amount', { hasText: /^\d\d,\d{3}/ }).waitFor({ timeout: PATIENCE });
  await pay(who);
}

async function pay(who) {
  await click(who, 'Agree and pay in');
  await who.page.getByRole('button', { name: 'Agree and pay in' }).waitFor({ state: 'detached', timeout: PATIENCE });
}

async function roomOne([a, b, c]) {
  const everyone = [a, b, c];
  const url = await openRoom(a, [b, c], { note: 'Open invoices between the three of us up to 30 November' });
  await see(a, 'What do you owe each member');
  await click(a, 'Copy the link to this room');
  equal('copied link', await a.page.evaluate(() => navigator.clipboard.readText()), url);
  await shot(a, 'enter');
  await Promise.all([b.page.goto(url), c.page.goto(url)]);

  // B checks the note it was sent and gives A a name. Both stay in B's browser.
  await b.page.getByLabel('Paste the text you were sent').fill('Open invoices between the three of us');
  await see(b, 'This is not the text this room was opened with.');
  await b.page.getByLabel('Paste the text you were sent').fill(' Open invoices between the three of us up to 30 November\n');
  await see(b, 'This is exactly the text this room was opened with.');
  await b.page.getByRole('button', { name: /^Name for 0x/ }).first().click();
  await b.page.getByPlaceholder(/^0x/).fill(a.label);
  await click(b, 'Save');
  await see(b, a.label);

  await enter(a, everyone, { [b.label]: '1,200' });
  await enter(b, everyone, { [a.label]: '300', [c.label]: '900.50' });
  await see(a, /Waiting for .* to enter debts/);
  await shot(a, 'waiting-for-debts');
  await enter(c, everyone, { [a.label]: '2000' });
  equal('A will receive, first version', await amountBy(a, 'You will receive'), '1,100');

  equal('B will pay, first version', await amountBy(b, 'You will pay'), '0.50');

  // C changes its row after A and B have looked. A must look again before it can pay in.
  await click(c, 'Change what I owe');
  await see(c, 'This replaces your whole row.');
  await shot(c, 'change-row');
  await enter(c, everyone, { [a.label]: '1500.25' }, 'Encrypt and replace my row');
  await see(a, 'It said it owes you 2,000. Now it says 1,500.25.');
  if (await a.page.getByRole('button', { name: 'Agree and pay in' }).isEnabled()) throw new Error('A could pay in without looking again');
  await shot(a, 'look-again');
  await a.page.reload();
  await see(a, 'It said it owes you 2,000. Now it says 1,500.25.');
  say('the change is still shown after a reload');
  await click(a, 'I have checked the new amounts');
  await see(b, 'What it owes you is still 0.');
  await click(b, 'I have checked the new amounts');

  equal('A will receive', await amountBy(a, 'You will receive'), '600.25');
  equal('B will pay', await amountBy(b, 'You will pay'), '0.50');
  equal('C will pay', await amountBy(c, 'You will pay'), '599.75');
  await see(c, 'so your balance is too small');
  await shot(c, 'pay-too-small');

  await getMoneyAndPay(a);
  await see(a, /Your payment is in. Waiting for/);
  await Promise.all([getMoneyAndPay(b), getMoneyAndPay(c)]);
  await a.page.getByRole('button', { name: 'Settle everything' }).waitFor({ timeout: PATIENCE });
  await shot(a, 'ready-to-settle');
  await click(a, 'Settle everything');
  await Promise.all(everyone.map((who) => see(who, 'Every debt in the room is settled')));
  await Promise.all(everyone.map((who) => who.page.locator('.statement').waitFor({ timeout: PATIENCE })));
  const total = (who) => who.page.locator('.statement-total td').last().innerText();
  equal('A statement net', await total(a), '600.25');
  equal('B statement net', await total(b), '−0.50');
  equal('C statement net', await total(c), '−599.75');
  equal('A result', await a.page.locator('.result .amount').innerText(), '600.25');

  const [file] = await Promise.all([a.page.waitForEvent('download'), click(a, 'Download my statement (CSV)')]);
  const csv = await new Response(await file.createReadStream()).text();
  if (!csv.includes(`"Total",,1200.00,1800.25,600.25,cUSDC,`)) throw new Error(`unexpected statement:\n${csv}`);
  say(`statement ${file.suggestedFilename()}\n${csv}`);
  await a.page.waitForTimeout(1500);
  await shot(a, 'settled');
}

async function roomTwo([a, b, c, d]) {
  const everyone = [a, b, c, d];
  const url = await openRoom(a, [b, c, d], { publish: true });
  await Promise.all([b, c, d].map((who) => who.page.goto(url)));
  await Promise.all([
    enter(a, everyone, { [b.label]: '1000' }),
    enter(b, everyone, { [c.label]: '800' }),
    enter(c, everyone, { [a.label]: '500' }),
    enter(d, everyone, { [a.label]: '30,000', [c.label]: '125.75' }),
  ]);
  equal('A will receive', await amountBy(a, 'You will receive'), '29,500');
  equal('D will pay', await amountBy(d, 'You will pay'), '30,125.75');
  await see(d, 'so your balance is too small');
  await Promise.all([pay(a), pay(b), pay(c)]);
  await shot(a, 'paid-waiting');
  await click(d, 'Pay in anyway');
  await see(d, 'Your payment did not go through.');
  await shot(d, 'short');
  // Before the room closes, nobody but D may learn who was short.
  await see(a, 'Somebody is short.');
  await shot(a, 'other-is-short');
  await click(a, 'Settle anyway');
  await see(a, `${d.label} was short, so everyone got their money back`);
  await see(d, 'You were short, so everyone got their money back');
  await shot(a, 'refunded');

  // A starts again with everyone by mistake, and then without D. The second room replaces the first.
  await a.page.getByRole('checkbox', { name: d.label }).check();
  await click(a, 'Start again with everyone');
  await a.page.waitForURL((next) => next.href !== url, { timeout: PATIENCE });
  const mistake = a.page.url();
  await a.page.goto(url);
  await a.page.getByText('Start again with other members instead').click({ timeout: PATIENCE });
  await shot(a, 'replace');
  await click(a, `Settle without ${d.label}`);
  await a.page.waitForURL((next) => next.href !== url && next.href !== mistake, { timeout: PATIENCE });
  const again = a.page.url();
  await see(b, 'This room was started again.');
  await Promise.all([b.page.goto(again), c.page.goto(again)]);
  equal('A will pay in the second try', await amountBy(a, 'You will pay'), '500');
  equal('B will receive in the second try', await amountBy(b, 'You will receive'), '200');
  equal('C will receive in the second try', await amountBy(c, 'You will receive'), '300');
  await see(a, 'now with 3 members');
  if (await a.page.getByRole('button', { name: 'Change what I owe' }).count()) throw new Error('A could change debts that were carried over');
  await shot(a, 'second-try');
  await getMoneyAndPay(a);
  await Promise.all([pay(b), pay(c)]);
  await click(c, 'Settle everything');
  await Promise.all([a, b, c].map((who) => who.page.locator('.statement').waitFor({ timeout: PATIENCE })));
  equal('A result in the second try', await a.page.locator('.result .amount').innerText(), '500');
  await d.page.goto(again);
  await see(d, 'Are you a member?');
  await d.page.locator('.debt-book .sealed').first().waitFor();
  if (await d.page.locator('.amount').count()) throw new Error('an outsider can read an amount');
  await shot(d, 'outsider');
  return again;
}

const part = process.env.PART;
const team = [];
try {
  team.push(...(await Promise.all(['Ash Printing', 'Baker Tools', 'Cole Joinery', 'Dray Haulage'].map(member))));
  const [a] = team;
  await shot(a, 'rooms-empty');
  if (part !== '2') {
    await roomOne(team.slice(0, 3));
    say('room of three settled');
  }
  if (part !== '1') {
    await roomTwo(team);
    say('refund and second try ok');
  }
  await a.page.goto(`${base}/rooms`);
  await see(a, 'Rooms you are in');
  await a.page.locator('.room-item .pill.good').first().waitFor({ timeout: PATIENCE });
  await shot(a, 'rooms-list');
} catch (error) {
  for (const who of team) await shot(who, `failure-${who.label.split(' ')[0]}`).catch(() => undefined);
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (errors.length) {
    console.error(errors.slice(0, 12).join('\n'));
    process.exitCode = 1;
  }
  await browser.close();
}
