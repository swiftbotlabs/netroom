// Plays the whole practice run as a brand-new visitor and saves what happened, step by step.
//   node roundtrip.mjs local
//   NETROOM_KEY_FILE=/path/to/key node roundtrip.mjs bscTestnet
//   node roundtrip.mjs bscTestnet read      # only the second half, if Zama's network could not open the values before
// The visitor is a fresh key each time; the key file only pays its gas. Three rooms are played: one that settles, one
// where a firm cannot pay and everyone is refunded, and the same debts again without that firm.
//
// First everything that happens on chain, then everything that has to be read. The first half needs no decryption at
// all, so it works while decryption is down. What it did is kept in deployments/roundtrip.<network>.unread.json,
// together with the visitor's throwaway key (git ignores that file), until the second half has read the results.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { parseEther, parseEventLogs } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { artifact, connect, fheSdk, loadAccount, pickNetwork, readDeployment, root, sender, writeJson } from './lib.mjs';

const USD = 1_000_000n;
const NAMES = ['You', 'Alder Mills', 'Birch Freight', 'Cedar Packaging', 'Dune Retail'];
const OWES = [3_900n * USD, 0n, 900n * USD, 0n];

const network = pickNetwork();
const { netroom, practiceDesk, token } = readDeployment(network);
const NET = { address: netroom, abi: artifact('Netroom').abi };
const DESK = { address: practiceDesk, abi: artifact('PracticeDesk').abi };
const TOKEN = { address: token, abi: artifact('TestConfidentialUSDC').abi };
const unreadPath = `${root}deployments/roundtrip.${network.name}.unread.json`;
const path = `${root}deployments/roundtrip.${network.name}.json`;

const timings = {};
async function timed(label, work) {
  const start = Date.now();
  const result = await work();
  timings[label] = Math.max(timings[label] ?? 0, Date.now() - start);
  console.log(`${`  (${label})`.padEnd(34)} ${((Date.now() - start) / 1000).toFixed(1)} s`);
  return result;
}
const check = (ok, text) => {
  if (!ok) throw new Error(`Check failed: ${text}`);
  console.log(`  ok: ${text}`);
};
const sum = (list) => list.reduce((a, b) => a + b, 0n);

// ---- 1. on chain ---------------------------------------------------------------------------------

async function play() {
  const key = generatePrivateKey();
  const visitor = await connect(network, privateKeyToAccount(key));
  const { publicClient } = visitor;
  const funder = await connect(network, loadAccount(network));
  const value = parseEther(process.env.VISITOR_GAS || (network.name === 'local' ? '1' : '0.01'));
  const topUp = await funder.walletClient.sendTransaction({ to: visitor.account.address, value });
  await publicClient.waitForTransactionReceipt({ hash: topUp });
  console.log(`Visitor ${visitor.account.address}`);
  const sdk = await fheSdk(network, visitor);

  async function room(title, open) {
    console.log(`\n${title}`);
    const { send, log } = sender(visitor);
    const roomId = await open(send);
    const { timestamp } = await publicClient.getBlock();
    await send('let Netroom collect', { ...TOKEN, functionName: 'setOperator', args: [netroom, Number(timestamp) + 3600] });
    const { version } = await publicClient.readContract({ ...NET, functionName: 'getRoom', args: [roomId] });
    await send('agree and pay in', { ...NET, functionName: 'fund', args: [roomId, version] });
    await send('practice firms pay in', { ...DESK, functionName: 'partnersFund', args: [roomId] });
    await send('settle', { ...NET, functionName: 'settle', args: [roomId] });
    return { roomId, log };
  }

  const start = (shortfall) => async (send) => {
    const receipt = await send('start practice room', { ...DESK, functionName: 'start', args: [shortfall] });
    const [started] = parseEventLogs({ abi: DESK.abi, logs: receipt.logs, eventName: 'PracticeStarted' });
    const { roomId } = started.args;
    const { encryptedValues, inputProof } = await timed('encrypt my row', () =>
      sdk.encrypt({ values: OWES.map((v) => ({ value: v, type: 'euint64' })), contractAddress: netroom, userAddress: visitor.account.address }));
    await send('submit my row', { ...NET, functionName: 'submit', args: [roomId, encryptedValues, inputProof] });
    return roomId;
  };

  const first = await room('Room 1: everyone pays', start(false));
  const second = await room('Room 2: Dune Retail cannot pay', start(true));
  const third = await room('Room 3: room 2 again, without Dune Retail', async (send) => {
    const { timestamp } = await publicClient.getBlock();
    const receipt = await send('run again without Dune', { ...NET, functionName: 'rerun', args: [second.roomId, 0b01111n, timestamp + 7200n] });
    const [carried] = parseEventLogs({ abi: NET.abi, logs: receipt.logs, eventName: 'RoomCarriedOver' });
    return carried.args.toRoomId;
  });
  writeJson(unreadPath, { key, netroom, playedAt: new Date().toISOString(), timings, rooms: [first, second, third] });
}

// ---- 2. reading ----------------------------------------------------------------------------------

async function readResults() {
  const played = JSON.parse(readFileSync(unreadPath, 'utf8'));
  if (played.netroom !== netroom) throw new Error('That run was played on another deployment. Play a new one.');
  Object.assign(timings, played.timings);
  const visitor = await connect(network, privateKeyToAccount(played.key));
  const read = (functionName, args) => visitor.publicClient.readContract({ ...NET, functionName, args });
  const sdk = await fheSdk(network, visitor);
  const mine = async (handles) => {
    const real = handles.filter((h) => BigInt(h) !== 0n);
    const values = await timed('read my own values', () =>
      sdk.decryption.decryptValues(real.map((encryptedValue) => ({ encryptedValue, contractAddress: netroom }))));
    return handles.map((h) => (BigInt(h) === 0n ? 0n : values[h]));
  };

  // A permit is dated by this machine's clock and checked against the latest block, which can be some seconds behind.
  await sdk.permits.grantPermit([netroom]);
  const granted = BigInt(Math.floor(Date.now() / 1000));
  while ((await visitor.publicClient.getBlock()).timestamp <= granted) await new Promise((resolve) => setTimeout(resolve, 1_000));

  const rooms = [];
  for (const { roomId: id, log } of played.rooms) {
    const roomId = BigInt(id);
    console.log(`\nReading room ${roomId}`);
    const room = await read('getRoom', [roomId]);
    const size = room.size;
    const lines = await read('getLines', [roomId]);
    const seat = await read('getSeat', [roomId, 0n]);
    const others = Array.from({ length: size - 1 }, (_, i) => i + 1);
    const all = await mine([
      ...others.map((i) => lines[i]), ...others.map((i) => lines[i * size]),
      seat.toPay, seat.toReceive, seat.paidIn, seat.paidOut, room.settledOk, seat.whoPaid,
    ]);
    const myRow = all.slice(0, size - 1);
    const owedToMe = all.slice(size - 1, 2 * (size - 1));
    const [toPay, toReceive, paidIn, paidOut, settledFlag, bits] = all.slice(2 * (size - 1));
    const settled = Boolean(settledFlag);
    const whoPaid = Array.from({ length: size }, (_, i) => (Number(bits) & (1 << i)) !== 0);
    const myNet = sum(owedToMe) - sum(myRow);
    console.log(`  owed to me: ${owedToMe.map((v, i) => `${NAMES[i + 1]} ${v / USD}`).join(', ')}`);

    check(myRow.join() === OWES.slice(0, size - 1).join(), 'the contract holds the debts I entered');
    check(toPay === (myNet < 0n ? -myNet : 0n) && toReceive === (myNet > 0n ? myNet : 0n), 'my net amount is the same as in plain arithmetic');
    check(paidIn === toPay, 'I paid in exactly what I had to');
    check(paidOut === (settled ? toReceive : paidIn), settled ? 'I received exactly what I was due' : 'I got back exactly what I paid in');

    let { totals } = {};
    if (room.publishTotals) {
      if (!room.recorded) {
        const handles = [room.settledOk, room.gross, room.net];
        const { clearValues, decryptionProof } = await timed('public totals', () => sdk.decryption.decryptPublicValues(handles));
        const [ok, gross, net] = handles.map((h) => clearValues[h]);
        const { send, log: more } = sender(visitor);
        await send('record the totals', { ...NET, functionName: 'recordTotals', args: [roomId, Boolean(ok), gross, net, decryptionProof] });
        log.push(...more);
      }
      totals = await read('getTotals', [roomId]);
      check(totals.settled === settled, 'the public result matches what members see');
      if (settled) console.log(`  owed in total ${totals.gross / USD}, actually paid ${totals.net / USD}`);
      else check(totals.gross === 0n && totals.net === 0n, 'a room that did not settle publishes no amounts');
    }
    const handles = { settledOk: room.settledOk, gross: room.gross, net: room.net };
    rooms.push({ roomId, log, myRow, owedToMe, myNet, settled, whoPaid, toPay, toReceive, paidIn, paidOut, totals, handles });
  }

  const [first, second, third] = rooms;
  console.log('');
  check(first.settled, 'room 1 settled');
  check(!second.settled, 'room 2 did not settle');
  check(second.whoPaid.join() === 'true,true,true,true,false', 'having paid, I can see that only Dune Retail was short');
  check(third.settled, 'room 3, without Dune Retail, settled');

  writeJson(path, {
    network: network.name, chainId: network.viem.id, netroom, practiceDesk, token,
    playedAt: played.playedAt, visitor: visitor.account.address, names: NAMES, slowest: timings, rooms,
  });
  rmSync(unreadPath);
  console.log(`\nAll checks passed. Wrote ${path}`);
}

if (process.argv[3] === 'read') {
  if (!existsSync(unreadPath)) throw new Error('Nothing is waiting to be read.');
} else {
  await play();
}
try {
  await readResults();
  process.exit(0);
} catch (error) {
  if (!existsSync(unreadPath) || /^Check failed/.test(error.message)) throw error;
  console.error(`\n${error.message}\n\nAll transactions are on chain. Only reading the results failed. When Zama's network opens new values again, run\n  node roundtrip.mjs ${network.name} read`);
  process.exit(3);
}
