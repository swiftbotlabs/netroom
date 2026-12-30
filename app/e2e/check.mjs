// Plays "check it as a stranger" and the auditor's view in real browsers against the local chain.
// Run the chain, deploy and dev server first. SHOTS=<folder> saves screenshots, PHONE=1 uses a phone screen.
//   node e2e/check.mjs [stranger] [auditor] [rooms]     (all three parts if none is named)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { numberToHex, parseEther, parseEventLogs, toFunctionSelector, zeroHash } from 'viem';
import { artifact, connect, fheSdk, freshAccount, NETWORKS, readDeployment, sender } from '../../scripts/lib.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const base = process.env.APP_URL ?? 'http://localhost:5173';
const shots = process.env.SHOTS;
const phone = process.env.PHONE === '1';
const parts = process.argv.slice(2);
const wanted = (part) => !parts.length || parts.includes(part);
const screen = phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } };
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const errors = [];
let n = 0;

async function visitor(name) {
  const page = await (await browser.newContext(screen)).newPage();
  page.on('pageerror', (e) => errors.push(`${name}, page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !page.expectErrors && errors.push(`${name}, console: ${m.text()}`));
  return Object.assign(page, {
    press: (label) => page.getByRole('button', { name: label, exact: true }).click({ timeout: 20_000 }),
    see: (text) => page.getByText(text).first().waitFor({ timeout: 25_000 }),
    shot: async (label) => {
      await page.evaluate(() => window.scrollTo(0, 0));
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(wide <= 0, `${label}: the page scrolls sideways by ${wide} px`);
      if (shots) await page.screenshot({ path: `${shots}/${phone ? 'phone' : 'desk'}-${String(++n).padStart(2, '0')}-${label}.png`, fullPage: true });
    },
  });
}

const began = Date.now();
const ok = (text) => console.log(`ok, ${((Date.now() - began) / 1000).toFixed(0)} s: ${text}`);
const marks = (page) => page.locator('#proof [data-proof]').evaluateAll((lines) => lines.map((line) => line.dataset.state));

async function practice(page, button) {
  await page.goto(`${base}/practice`);
  await page.press(button);
  await page.see('What do you owe each firm?');
  await page.press('Encrypt and submit');
  await page.see(/You will (receive|pay)/);
  await page.press('Agree and pay in');
  await page.press('Settle everything');
  await page.see(/of debt, settled with|could not pay, so everyone/);
  // The room is saved before the totals are, so wait until the page is idle.
  await page.getByRole('link', { name: 'Check it as a stranger' }).or(page.getByText('Settle without')).first().waitFor({ timeout: 25_000 });
  return page.evaluate(() => JSON.parse(localStorage.getItem('netroom.practice.room')).id);
}

/** Three wallets with a room that does not publish anything, played from here. */
async function privateRoom(finish) {
  const network = { name: 'local', ...NETWORKS.local };
  const deployed = readDeployment(network);
  const NET = { address: deployed.netroom, abi: artifact('Netroom').abi };
  const TOKEN = { address: deployed.token, abi: artifact('TestConfidentialUSDC').abi };
  const members = await Promise.all([1, 2, 3].map(() => connect(network, freshAccount())));
  const { publicClient } = members[0];
  for (const { account } of members) await publicClient.request({ method: 'hardhat_setBalance', params: [account.address, numberToHex(parseEther('1'))] });
  const quiet = console.log;
  console.log = () => undefined;
  try {
    const { timestamp } = await publicClient.getBlock();
    const receipt = await sender(members[0]).send('open', { ...NET, functionName: 'open', args: [members.map((m) => m.account.address), timestamp + 86_400n, false, zeroHash] });
    const id = parseEventLogs({ abi: NET.abi, logs: receipt.logs, eventName: 'RoomOpened' })[0].args.roomId;
    if (finish === 'open') return id;
    for (const member of members) {
      const sdk = await fheSdk(network, member);
      const row = await sdk.encrypt({ values: [0n, 0n].map((value) => ({ value, type: 'euint64' })), contractAddress: NET.address, userAddress: member.account.address });
      await sender(member).send('submit', { ...NET, functionName: 'submit', args: [id, row.encryptedValues, row.inputProof] });
    }
    for (const member of finish === 'unwind' ? members.slice(0, 1) : members) {
      await sender(member).send('operator', { ...TOKEN, functionName: 'setOperator', args: [NET.address, Number(timestamp) + 86_400] });
      await sender(member).send('fund', { ...NET, functionName: 'fund', args: [id, 3] });
    }
    await sender(members[0]).send(finish, { ...NET, functionName: finish, args: [id] });
    return id;
  } finally {
    console.log = quiet;
  }
}

async function strangerChecks(id) {
  const page = await visitor('stranger');
  await page.goto(`${base}/check/${id}`);
  await page.see('What they owe each other');
  assert.equal(await page.getByRole('button', { name: 'Open a wallet' }).count(), 1, 'the stranger has no wallet');
  // Every line is sealed, also where a firm owes nothing, and no two of them look the same.
  const lines = await page.locator('.debt-book .sealed').allInnerTexts();
  assert.equal(lines.length, 20);
  assert.equal(new Set(lines).size, 20, 'no two lines may look the same');
  assert.equal(await page.locator('.debt-book .amount').count(), 0, 'no line is readable');
  await page.see('opened the room');
  await page.see('The totals were stored, with their proof');
  await page.shot('check-before');
  await page.press('Check the totals');
  await page.see(/of debt, settled with/);
  assert.deepEqual(await marks(page), ['done', 'done', 'done']);
  ok(`room ${id}: all three lines pass without a wallet`);

  await page.press('Now try it with a false total');
  await page.see(/The chain refused it/);
  await page.shot('check-done');

  const tampered = await page.evaluate(async (room) => {
    const [{ totalsAreSigned }, { readPublic }, { loadRoom }] = await Promise.all([import('/src/pages/checkChain.ts'), import('/src/chain/fhe.ts'), import('/src/chain/netroom.ts')]);
    const found = await loadRoom(BigInt(room));
    const { values, proof } = await readPublic([found.settledOk, found.gross, found.net]);
    const totals = { settled: values[0], gross: values[1], net: values[2] };
    const ask = (change, signatures = proof) => totalsAreSigned(found, { ...totals, ...change }, signatures);
    return {
      real: await ask({}),
      net: await ask({ net: totals.net + 1n }),
      gross: await ask({ gross: totals.gross - 1n }),
      settled: await ask({ settled: !totals.settled }),
      signature: await ask({}, `${proof.slice(0, 20)}${proof[20] === '0' ? '1' : '0'}${proof.slice(21)}`),
      otherRoom: await totalsAreSigned({ ...found, net: found.gross }, totals, proof),
    };
  }, id);
  assert.deepEqual(tampered, { real: true, net: false, gross: false, settled: false, signature: false, otherRoom: false });
  ok('a wrong total, a wrong outcome, a changed signature and a swapped ciphertext are all refused');

  // Zama's relayer is down: the proof that was stored on the chain still works.
  const down = await visitor('relayer down');
  down.expectErrors = true;
  await cutRelayer(down);
  await down.goto(`${base}/check/${id}`);
  await down.see('The totals were stored, with their proof');
  await down.press('Check the totals');
  await down.see("Zama's testnet can't open sealed values right now.");
  await down.shot('check-relayer-down');
  await down.press('Use the proof stored on the chain');
  await down.see(/of debt, settled with/);
  assert.deepEqual(await marks(down), ['done', 'done', 'done']);
  ok('without the relayer, the stored proof passes the same check');
}

/** The local stand-in for the relayer reads plaintexts from the chain. Refusing those reads is an outage. */
async function cutRelayer(page) {
  const reads = ['plaintexts(bytes32)', 'publicDecrypt(bytes32[])'].map((name) => toFunctionSelector(name).slice(2));
  await page.route('http://127.0.0.1:8545/**', (route) => (reads.some((read) => route.request().postData()?.includes(read)) ? route.abort() : route.continue()));
}

async function otherRooms(refunded) {
  const page = await visitor('stranger 2');
  await page.goto(`${base}/check/${refunded}`);
  await page.press('Check the totals');
  await page.see('At least one firm was short, so everyone got their money back');
  assert.deepEqual(await marks(page), ['done', 'done', 'done']);
  await page.shot('check-refunded');
  for (const [finish, text] of [
    ['open', 'This room keeps its totals to itself. When it closes'],
    ['settle', 'This room keeps its totals to itself, so there is nothing to check.'],
    ['unwind', 'This room was called off before every member had paid in'],
  ]) {
    await page.goto(`${base}/check/${await privateRoom(finish)}`);
    await page.see(text);
    await page.see('opened the room');
    await page.shot(`check-private-${finish}`);
  }

  // Public nodes forget old logs. Some then answer with an error and some with an empty list.
  await page.route('http://127.0.0.1:8545/**', (route) => {
    const { id, method } = route.request().postDataJSON();
    return method === 'eth_getLogs' ? route.fulfill({ json: { jsonrpc: '2.0', id, result: [] } }) : route.continue();
  });
  await page.goto(`${base}/check/${refunded}`);
  await page.see('The public nodes no longer have the event logs of this room');
  await page.press('Check the totals');
  await page.see('At least one firm was short, so everyone got their money back');
  await page.goto(`${base}/check/999999`);
  await page.see('There is no room 999999');
  ok('refunded, open, private and called-off rooms each say what a stranger learns, also without old logs');
}

/** Any page can call the app's own modules, because the dev server serves them one by one. */
const giveViewTo = (member, auditor) =>
  member.evaluate(async (address) => {
    const [{ giveView }, { openGuest }] = await Promise.all([import('/src/chain/fhe.ts'), import('/src/chain/wallet.ts')]);
    const wallet = openGuest(false);
    await giveView(wallet, address, new Date(Date.now() + 2 * 3_600_000));
    return wallet.address;
  }, auditor);

/** The auditor opens the link that a member of a refunded room sent. */
async function auditorReadsRefund(auditor) {
  const member = await visitor('member of a refunded room');
  await practice(member, "Start with a firm that can't pay");
  const address = await auditor.evaluate(async () => (await import('/src/chain/wallet.ts')).openGuest(false).address);
  await auditor.goto(`${base}/auditor?member=${await giveViewTo(member, address)}`);
  await auditor.see(/You can read this member's lines until/);
  await auditor.press("Read this member's lines");
  await auditor.see('The room did not settle, because Dune Retail did not pay in full.');
  await auditor.shot('auditor-refunded-room');
  ok('in a refunded room, the auditor sees who was short, as the member does');
}

async function auditorReads(member, id) {
  const auditor = await visitor('auditor');
  await auditor.goto(`${base}/auditor`);
  await auditor.press('Read as an auditor');
  await auditor.locator('main').getByRole('button', { name: 'Open a wallet' }).click();
  await auditor.press('Use a guest wallet');
  await auditor.see('Before you can read anything');
  await auditor.shot('auditor-no-member');
  const address = await auditor.locator('main .mono.small').first().innerText();

  const own = await member.evaluate(async (room) => {
    const [{ readMine }, { loadRoom }, { openGuest }] = await Promise.all([import('/src/chain/fhe.ts'), import('/src/chain/netroom.ts'), import('/src/chain/wallet.ts')]);
    const wallet = openGuest(false);
    const found = await loadRoom(BigInt(room));
    const clear = await readMine(wallet, [...found.lines[0], ...found.lines.map((row) => row[0]), found.seats[0].paidIn, found.seats[0].paidOut]);
    const read = (handle) => clear[handle]?.toString();
    return { address: wallet.address, row: found.lines[0].map(read), column: found.lines.map((row) => read(row[0])), paidIn: read(found.seats[0].paidIn), paidOut: read(found.seats[0].paidOut) };
  }, id);

  await auditor.getByLabel("Member's address").fill(own.address.toLowerCase());
  await auditor.see("You cannot read this member's lines.");
  await auditor.shot('auditor-refused');
  ok('without a view the auditor is told so');

  await member.goto(`${base}/auditor`);
  await member.getByLabel("Auditor's address").fill('0x1234');
  await member.see('A complete address starts with 0x');
  await member.getByLabel("Auditor's address").fill(own.address);
  await member.see('This is your own address.');
  await member.getByLabel("Auditor's address").fill(address);
  await member.see('Cannot read your lines');
  await member.press('1 day');
  await member.press('Let this address read my lines');
  await member.see(/Can read your lines until/);
  await member.shot('member-gave-view');

  await auditor.see(/You can read this member's lines until/);
  await auditor.getByLabel('Room', { exact: true }).selectOption(String(id));
  await auditor.shot('auditor-before-read');
  await auditor.press("Read this member's lines");
  await auditor.see('The room settled, so all of these debts are paid.');
  await auditor.waitForTimeout(700);
  await auditor.shot('auditor-read');
  const units = (text) => (/^[\d,.]+$/.test(text) ? BigInt(Math.round(Number(text.replaceAll(',', '')) * 1e6)).toString() : text);
  const cells = await auditor.locator('.debt-book tbody tr').evaluateAll((rows) => rows.map((row) => [...row.querySelectorAll('td')].map((cell) => (cell.querySelector('.amount') ?? cell).innerText)));
  for (let i = 1; i < 5; ++i) {
    assert.equal(units(cells[0][i]), own.row[i], `what the member owes seat ${i}`);
    assert.equal(units(cells[i][0]), own.column[i], `what seat ${i} owes the member`);
  }
  assert.equal(await auditor.locator('.debt-book .amount').count(), 8, 'only the row and the column of the member are open');
  assert.equal(await auditor.locator('.debt-book .sealed').count(), 12, 'the other twelve lines stay sealed');
  const line = async (label) => units(await auditor.locator('.sum-line', { hasText: label }).locator('.amount').innerText());
  assert.equal(await line('It paid in'), own.paidIn);
  assert.equal(await line('It was paid out'), own.paidOut);
  ok("the auditor's values equal the member's own, and nothing else opens");

  await member.press('End now');
  await member.see('Cannot read your lines');
  await member.shot('member-ended-view');
  await auditor.see("You cannot read this member's lines.");
  assert.equal(await auditor.locator('.debt-book').count(), 0, 'the amounts are gone from the page');
  const again = await auditor.evaluate(
    async ([room, owner]) => {
      const [{ readAsAuditor }, { loadRoom }, { openGuest }] = await Promise.all([import('/src/chain/fhe.ts'), import('/src/chain/netroom.ts'), import('/src/chain/wallet.ts')]);
      const found = await loadRoom(BigInt(room));
      return readAsAuditor(openGuest(false), owner, [found.lines[0][1]]).then(() => 'read', (error) => error.code);
    },
    [id, own.address],
  );
  assert.equal(again, 'DELEGATION_NOT_FOUND');
  ok('after the member ends the view, the auditor cannot read any more');
  return auditor;
}

try {
  if (wanted('stranger') || wanted('auditor')) {
    const member = await visitor('member');
    const settled = await practice(member, 'Start');
    if (wanted('stranger')) await strangerChecks(settled);
    if (wanted('auditor')) await auditorReadsRefund(await auditorReads(member, settled));
  }
  if (wanted('rooms')) await otherRooms(await practice(await visitor('member 2'), "Start with a firm that can't pay"));
  if (errors.length) throw new Error(errors.slice(0, 10).join('\n'));
  console.log('All checks passed.');
} catch (error) {
  console.error(error.stack ?? error);
  if (errors.length) console.error(errors.slice(0, 10).join('\n'));
  if (shots) for (const [i, context] of browser.contexts().entries()) await context.pages()[0]?.screenshot({ path: `${shots}/failure-${i}.png`, fullPage: true });
  process.exitCode = 1;
} finally {
  await browser.close();
}
