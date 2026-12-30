// Tries to read every sealed value in every room, with plain requests to Zama's network, and writes BREAKIN.md.
// It needs no key and sends no transaction.
//   node break-in.mjs bscTestnet [first room] [last room]
//
// Every room is asked for twice: as anybody, and with the signature of a key made for this run. As a control the
// same request also asks for the values that rooms did publish. If those did not open, a refusal would mean nothing.
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, encodeAbiParameters, fallback, http, numberToHex, parseAbi, zeroHash } from 'viem';
import { bscTestnet as preset } from '@zama-fhe/sdk/chains';
import { askInPublic, askWithKey, count, RELAYER } from '../app/src/chain/relayer.ts';
import { artifact, freshAccount, pickNetwork, readDeployment, root } from './lib.mjs';

const network = pickNetwork();
if (network.name !== 'bscTestnet') throw new Error("Zama's network only knows the public testnet.");
const deployed = readDeployment(network);
const nodes = [network.rpc, 'https://bsc-testnet.bnbchain.org', 'https://97.rpc.thirdweb.com'];
const client = createPublicClient({ chain: network.viem, transport: fallback(nodes.map((url) => http(url, { retryCount: 2 }))) });
const NET = { address: deployed.netroom, abi: artifact('Netroom').abi };
const read = (functionName, args = []) => client.readContract({ ...NET, functionName, args });
const VERIFIER = parseAbi(['function verifyDecryptionEIP712KMSSignatures(bytes32[] handles, bytes result, bytes proof) returns (bool)']);

const rooms = Number(await read('roomCount'));
const first = Number(process.argv[3] ?? 1);
const last = Math.min(Number(process.argv[4] ?? rooms), rooms);
const stranger = freshAccount();
const block = await client.getBlockNumber();
console.log(`Rooms ${first} to ${last} of ${rooms}, block ${block}, stranger ${stranger.address}`);

/** Values that the members keep to themselves, and values that the contract opened for everyone. */
async function valuesOf(id) {
  const [room, members, lines] = await Promise.all([read('getRoom', [id]), read('getMembers', [id]), read('getLines', [id])]);
  const seats = await Promise.all(members.map((_, i) => read('getSeat', [id, BigInt(i)])));
  const open = room.stage === 2 && room.publishTotals ? [room.settledOk, room.gross, room.net] : [];
  const sealed = [
    ...lines,
    ...seats.flatMap((s) => [s.toPay, s.toReceive, s.paidIn, s.ok, s.paidOut, s.whoPaid]),
    ...(open.length ? [] : [room.settledOk, room.gross, room.net]),
  ];
  return { sealed: [...new Set(sealed.filter((handle) => handle !== zeroHash && !open.includes(handle)))], open, debts: lines.filter((h) => h !== zeroHash).length };
}

async function control(open) {
  const answer = await askInPublic(open);
  if (count(answer, 'opened') !== open.length) return { opened: 0, said: answer.said };
  const words = encodeAbiParameters(open.map(() => ({ type: 'uint256' })), open.map((handle) => answer.values[handle]));
  const { result } = await client.simulateContract({ address: preset.kmsContractAddress, abi: VERIFIER, functionName: 'verifyDecryptionEIP712KMSSignatures', args: [open, words, answer.proof] });
  return { opened: result ? open.length : 0, said: 'signatures not accepted' };
}

const sum = { rooms: 0, debts: 0, sealed: 0, publicRefused: 0, strangerRefused: 0, read: 0, unclear: 0, open: 0, opened: 0, slowest: 0, words: new Set() };
const troubled = [];
async function attack(id) {
  const { sealed, open, debts } = await valuesOf(BigInt(id));
  sum.rooms++;
  sum.debts += debts;
  sum.sealed += sealed.length;
  sum.open += open.length;
  const ask = async (send) => {
    // One more try if the network did not answer. A refusal is never asked again, and neither is an opened value.
    let answer = await send();
    if (count(answer, 'unclear')) answer = await send();
    sum.slowest = Math.max(sum.slowest, answer.ms);
    sum.read += count(answer, 'opened') + count(answer, 'allowed');
    sum.unclear += count(answer, 'unclear');
    if (answer.label) sum.words.add(answer.label);
    if (count(answer, 'refused') !== sealed.length) troubled.push(`room ${id}: ${answer.said.slice(0, 200)}`);
    return count(answer, 'refused');
  };
  if (sealed.length) {
    // Not `sum.x += await ...`: that would forget what the other rooms add in the meantime.
    const [asAnybody, asStranger] = [await ask(() => askInPublic(sealed)), await ask(() => askWithKey(stranger, deployed.netroom, sealed))];
    sum.publicRefused += asAnybody;
    sum.strangerRefused += asStranger;
  }
  if (open.length) {
    const { opened, said } = await control(open);
    sum.opened += opened;
    if (opened !== open.length) troubled.push(`room ${id}, control: ${said}`);
  }
  console.log(`room ${String(id).padStart(3)}: ${sealed.length} sealed values tried, ${open.length} published`);
}

// A few rooms at a time. The network allows far more, but there is no hurry.
const queue = Array.from({ length: last - first + 1 }, (_, i) => first + i)[Symbol.iterator]();
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (const id of queue) await attack(id);
  }),
);

let twin = '';
if (deployed.openBook) {
  const { address } = deployed.openBook;
  const slots = await Promise.all(Array.from({ length: 25 }, (_, slot) => client.getStorageAt({ address, slot: numberToHex(slot) })));
  const debts = slots.map((slot) => BigInt(slot ?? 0)).filter((debt) => debt > 0n);
  twin = `| The same kind of debts in an ordinary contract, [\`${address}\`](https://testnet.bscscan.com/address/${address}) | ${debts.length} of ${debts.length} invoices read from its storage, ${(debts.reduce((a, b) => a + b, 0n) / 1_000_000n).toLocaleString('en-US')} dollars in all |\n`;
  console.log(`open book: ${debts.length} invoices read`);
}

const n = (value) => value.toLocaleString('en-US');
const clean = !troubled.length && sum.read === 0 && sum.publicRefused === sum.sealed && sum.strangerRefused === sum.sealed && sum.opened === sum.open && sum.open > 0;
const when = new Date().toISOString().slice(0, 16).replace('T', ' ');
const text = `# Breaking in

Written by \`scripts/break-in.mjs\` on ${when} UTC, at block ${block}. It takes every encrypted value that Netroom
[\`${deployed.netroom}\`](https://testnet.bscscan.com/address/${deployed.netroom}) holds, in rooms ${first} to ${last}, and asks Zama's
network (${RELAYER}) to open it. The requests are plain HTTPS. The SDK is left out, because it checks the access list itself and
would stop before the network is asked.

| What was tried | What came of it |
|---|---|
| ${n(sum.sealed)} sealed values, ${n(sum.debts)} of them debts, asked for as anybody | ${n(sum.publicRefused)} refused |
| The same ${n(sum.sealed)}, asked for with the signature of a stranger's key | ${n(sum.strangerRefused)} refused |
| Control: ${n(sum.open)} values that rooms did publish, with the same request | ${n(sum.opened)} opened, and Zama's verifier contract accepts the signatures |
${twin}
Read without permission: **${n(sum.read)}**. Without a clear answer: ${n(sum.unclear)}. The network's words for every refusal: ${[...sum.words].map((w) => `\`${w}\``).join(', ')}.
${troubled.length ? `\nNot as expected:\n\n${troubled.map((t) => `- ${t}`).join('\n')}\n` : ''}
## What this shows, and what it doesn't

- A refusal means that the contract gave the asker no access and that Zama's network kept to that. It is no proof that its key
  holders could not open a value together. [PRIVACY.md](PRIVACY.md) says whom you have to trust.
- The network also refuses values that don't exist. That is why there is a control, and why the script takes the values from
  the contract.
- Almost all rooms were opened by us while testing, with practice firms. What those firms owe is in their source code to
  within 1,023 dollars.
- A member's own key is not used here. The website does that at \`/break-in/<room>\`, and \`contracts/test/Privacy.t.sol\` tries every
  value with every member's key.

## Do it again

\`\`\`bash
cd scripts && npm ci && node break-in.mjs bscTestnet          # all rooms
node break-in.mjs bscTestnet 1 3                              # rooms 1 to 3
\`\`\`
`;
console.log(`\nrefused ${sum.publicRefused} + ${sum.strangerRefused} of 2 x ${sum.sealed}, read ${sum.read}, unclear ${sum.unclear}, control ${sum.opened} of ${sum.open}, slowest ${sum.slowest} ms`);
if (troubled.length) console.log(troubled.join('\n'));
if (first === 1 && last === rooms) {
  writeFileSync(`${root}BREAKIN.md`, text);
  console.log('Wrote BREAKIN.md');
}
process.exit(clean ? 0 : 1);
