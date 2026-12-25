// Rehearses everything that does not need decryption on a local copy of BSC testnet:
//   anvil --fork-url https://bsc-testnet-rpc.publicnode.com --port 8546
//   node deploy.mjs fork && node rehearse.mjs
// This runs our contracts against Zama's real contracts (access control, compute limits, proof checks) and
// against the official test cUSDC, with real encryption proofs, before a single test BNB is spent.
//
// The same on a local copy of BNB mainnet, with a token of our own and without the relayer:
//   anvil --fork-url https://bsc-rpc.publicnode.com --port 8547
//   node deploy.mjs mainnetFork && node rehearse.mjs mainnet
import { parseAbi, parseEther, parseEventLogs, zeroHash } from 'viem';
import { artifact, connect, fheSdk, freshAccount, NETWORKS, readDeployment, sender } from './lib.mjs';

const USD = 1_000_000n;
// From ZamaConfig.sol in @fhevm/solidity 0.14.9.
const ACL_ON_BNB_MAINNET = '0xf54F39596A0CADd7b6f3611053e710CC334f5bc9';
const what = process.argv[2] ?? 'practice';
const name = what === 'mainnet' ? 'mainnetFork' : 'fork';
const network = { name, ...NETWORKS[name] };
const { netroom, practiceDesk, token, usdc } = readDeployment(network);
const NET = { address: netroom, abi: artifact('Netroom').abi };
const DESK = { address: practiceDesk, abi: artifact('PracticeDesk').abi };
const TOKEN = { address: token, abi: artifact('TestConfidentialUSDC').abi };
const USDC = { address: usdc, abi: artifact('TestUSDC').abi };

async function person() {
  const clients = await connect(network, freshAccount());
  await clients.publicClient.request({ method: 'anvil_setBalance', params: [clients.account.address, `0x${parseEther('1').toString(16)}`] });
  return { ...clients, ...sender(clients), sdk: what === 'mainnet' ? undefined : await fheSdk(network, clients) };
}
const soon = async (who, seconds) => (await who.publicClient.getBlock()).timestamp + BigInt(seconds);
const encrypt = (who, amounts) =>
  who.sdk.encrypt({ values: amounts.map((value) => ({ value, type: 'euint64' })), contractAddress: netroom, userAddress: who.account.address });
const room = (who, id) => who.publicClient.readContract({ ...NET, functionName: 'getRoom', args: [id] });

async function myRow(me) {
  if (what !== 'mainnet') return encrypt(me, [4_200n * USD, 0n, 900n * USD, 0n]);
  // The mainnet relayer needs an account. A member may also enter a value it already has the right to use,
  // so this one says it owes Alder its whole balance: the 5,000 the desk just gave it.
  const balance = await me.publicClient.readContract({ ...TOKEN, functionName: 'confidentialBalanceOf', args: [me.account.address] });
  await me.send('practice: let Netroom use it', { address: ACL_ON_BNB_MAINNET, abi: parseAbi(['function allow(bytes32, address)']), functionName: 'allow', args: [balance, netroom] });
  return { encryptedValues: [balance, zeroHash, zeroHash, zeroHash], inputProof: '0x' };
}

async function practice() {
  const me = await person();
  const receipt = await me.send('practice: start', { ...DESK, functionName: 'start', args: [false] });
  const id = parseEventLogs({ abi: DESK.abi, logs: receipt.logs, eventName: 'PracticeStarted' })[0].args.roomId;
  const { encryptedValues, inputProof } = await myRow(me);
  await me.send('practice: submit', { ...NET, functionName: 'submit', args: [id, encryptedValues, inputProof] });
  await me.send('practice: allow', { ...TOKEN, functionName: 'setOperator', args: [netroom, Number(await soon(me, 3600))] });
  await me.send('practice: pay in', { ...NET, functionName: 'fund', args: [id, (await room(me, id)).version] });
  await me.send('practice: firms pay in', { ...DESK, functionName: 'partnersFund', args: [id] });
  await me.send('practice: settle', { ...NET, functionName: 'settle', args: [id] });
  if ((await room(me, id)).stage !== 2) throw new Error('the practice room did not close');
}

async function biggest(size = 10) {
  const all = await Promise.all(Array.from({ length: size }, person));
  const [first] = all;
  const receipt = await first.send(`${size} members: open`, {
    ...NET, functionName: 'open', args: [all.map((p) => p.account.address), await soon(first, 86_400), true, zeroHash],
  });
  const id = parseEventLogs({ abi: NET.abi, logs: receipt.logs, eventName: 'RoomOpened' })[0].args.roomId;
  const rows = [];
  for (const who of all) {
    const start = Date.now();
    rows.push(await encrypt(who, Array.from({ length: size - 1 }, (_, i) => BigInt(i + 1) * 100n * USD)));
    console.log(`row ${rows.length} encrypted in ${((Date.now() - start) / 1000).toFixed(1)} s`);
  }
  await Promise.all(all.map(async (who, i) => {
    await who.send(`member ${i}: submit`, { ...NET, functionName: 'submit', args: [id, rows[i].encryptedValues, rows[i].inputProof] });
    await who.send(`member ${i}: mint USDC`, { ...USDC, functionName: 'mint', args: [who.account.address, 10_000n * USD] });
    await who.send(`member ${i}: approve`, { ...USDC, functionName: 'approve', args: [token, 10_000n * USD] });
    await who.send(`member ${i}: wrap`, { ...TOKEN, functionName: 'wrap', args: [who.account.address, 10_000n * USD] });
    await who.send(`member ${i}: allow`, { ...TOKEN, functionName: 'setOperator', args: [netroom, Number(await soon(who, 3600))] });
  }));
  const { version } = await room(first, id);
  await Promise.all(all.map((who, i) => who.send(`member ${i}: pay in`, { ...NET, functionName: 'fund', args: [id, version] })));
  await first.send(`${size} members: settle`, { ...NET, functionName: 'settle', args: [id] });
  if ((await room(first, id)).stage !== 2) throw new Error('the big room did not close');
  const again = async (label) => first.send(label, { ...NET, functionName: 'rerun', args: [id, (1n << BigInt(size)) - 1n, await soon(first, 86_400)] });
  await again(`${size} members: run again`);
  // The most expensive call there is: replace a second room that all but one have paid into.
  const { next } = await room(first, id);
  const second = await room(first, next);
  await Promise.all(all.slice(1).map((who, i) => who.send(`member ${i + 1}: pay in again`, { ...NET, functionName: 'fund', args: [next, second.version] })));
  await again(`${size} members: replace`);
}

if (what === 'big') await biggest();
else await practice();
console.log('\nRehearsal passed.');
process.exit(0);
