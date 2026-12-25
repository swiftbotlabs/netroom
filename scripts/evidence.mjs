// Turns what really happened on BSC testnet into documentation, so that no number is typed by hand:
//   node evidence.mjs            writes EVIDENCE.md and the "Live" block in README.md
//   node evidence.mjs local      prints the same for the local chain, as a check
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { root } from './lib.mjs';

const name = process.argv[2] ?? 'bscTestnet';
const read = (file) => {
  const path = `${root}deployments/${file}`;
  if (!existsSync(path)) {
    console.error(`${path} is missing. Run deploy.mjs and roundtrip.mjs first.`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(path, 'utf8'));
};
const deployed = read(`${name}.json`);
const run = read(`roundtrip.${name}.json`);
if (run.netroom.toLowerCase() !== deployed.netroom.toLowerCase()) {
  console.error('The saved round trip was played on another deployment. Run roundtrip.mjs again.');
  process.exit(1);
}

const scan = 'https://testnet.bscscan.com';
const tx = (hash) => `[${hash.slice(0, 10)}…](${scan}/tx/${hash})`;
const address = (a) => `[\`${a}\`](${scan}/address/${a})`;
const usd = (units) => (Number(BigInt(units)) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 });
const day = (iso) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

const [settled, refunded, again] = run.rooms;
const saved = (t) => (100 - (Number(t.net) / Number(t.gross)) * 100).toFixed(1);
const steps = (room) => ['| Step | Transaction | Gas |', '|---|---|---|', ...room.log.map((s) => `| ${s.step} | ${tx(s.hash)} | ${s.gas.toLocaleString('en-US')} |`)].join('\n');
const totals = (room) => `Owed in total **${usd(room.totals.gross)}**, paid **${usd(room.totals.net)}** (${saved(room.totals)}% less).`;

const evidence = `# Evidence

Written by \`scripts/evidence.mjs\` from the run on ${day(run.playedAt)}. The visitor was a new key made for this run; the
other four firms were the practice contracts. All money is test money. Nothing here shows use by other people.

## Contracts on BSC testnet (chain 97)

| Contract | Address |
|---|---|
| Netroom | ${address(deployed.netroom)} |
| PracticeDesk | ${address(deployed.practiceDesk)} |
| cUSDCMock (Zama's) | ${address(deployed.token)} |
| USDCMock (Zama's) | ${address(deployed.usdc)} |

${steps({ log: deployed.steps })}

## Room ${settled.roomId}: everyone pays

${totals(settled)} The visitor owed ${usd(settled.myRow.reduce((a, b) => a + BigInt(b), 0n))}, was owed ${usd(settled.owedToMe.reduce((a, b) => a + BigInt(b), 0n))}, and
${BigInt(settled.myNet) >= 0n ? `received ${usd(settled.myNet)}` : `paid ${usd(-BigInt(settled.myNet))}`}.

${steps(settled)}

## Room ${refunded.roomId}: Dune Retail cannot pay

The room closed without settling, and the visitor got back exactly what it had paid in. The published totals are 0. The visitor, who had
paid in full, could read who was short: ${run.names.filter((_, i) => !refunded.whoPaid[i]).join(', ')}.

${steps(refunded)}

## Room ${again.roomId}: the same debts without Dune Retail

${totals(again)} Nobody entered a debt again.

${steps(again)}

## How long it took

| Step | Slowest in this run |
|---|---|
${Object.entries(run.slowest).map(([step, ms]) => `| ${step} | ${(ms / 1000).toFixed(1)} s |`).join('\n')}

## Check it yourself

- Open \`/check/${settled.roomId}\` in the app. It needs no wallet. It asks Zama's network for the totals, has the chain check the
  signatures, and compares them with what the contract stored.
- Or play it again: \`cd scripts && NETROOM_KEY_FILE=/path/to/key node roundtrip.mjs bscTestnet\`.
`;

const live = `<!-- live:start -->
| | |
|---|---|
| Netroom | ${address(deployed.netroom)} |
| PracticeDesk (test firms) | ${address(deployed.practiceDesk)} |
| Settles in | Zama's cUSDCMock ${address(deployed.token)} |
| A recorded run | room ${settled.roomId}: ${usd(settled.totals.gross)} owed, ${usd(settled.totals.net)} paid, ${tx(settled.log.find(({ step }) => step === 'settle').hash)} |

Every transaction of the recorded run is in [EVIDENCE.md](EVIDENCE.md).
<!-- live:end -->`;

if (name !== 'bscTestnet') {
  console.log(evidence);
  process.exit(0);
}
writeFileSync(`${root}EVIDENCE.md`, evidence);
const readme = readFileSync(`${root}README.md`, 'utf8');
const updated = readme.replace(/<!-- live:start -->[\s\S]*?<!-- live:end -->/, () => live);
if (updated === readme && !readme.includes(live)) throw new Error('README.md has no live:start/live:end block');
writeFileSync(`${root}README.md`, updated);
console.log('Wrote EVIDENCE.md and the live block in README.md');
