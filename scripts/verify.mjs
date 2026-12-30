// Publishes the source of the deployed contracts, so that anyone can read it on a block explorer.
//   node verify.mjs bscTestnet
// Sourcify needs no account. If ETHERSCAN_API_KEY is set, BscScan is asked as well.
import { readFileSync } from 'node:fs';
import { createPublicClient, encodeAbiParameters, http } from 'viem';
import { artifact, pickNetwork, readDeployment, root } from './lib.mjs';

const network = pickNetwork();
const { netroom, practiceDesk, token, openBook } = readDeployment(network);
const input = (name) => JSON.parse(readFileSync(`${root}scripts/artifacts/${name}.json`, 'utf8'));
const ours = input('verify-input');
const client = createPublicClient({ chain: network.viem, transport: http(network.rpc) });
const firms = await client.readContract({ address: practiceDesk, abi: artifact('PracticeDesk').abi, functionName: 'partnerList' });
const one = (value) => encodeAbiParameters([{ type: 'address' }], [value]).slice(2);
const targets = [
  { address: netroom, name: 'src/Netroom.sol:Netroom', args: one(token) },
  { address: practiceDesk, name: 'src/practice/PracticeDesk.sol:PracticeDesk', args: one(netroom) },
  ...firms.map((address) => ({ address, name: 'src/practice/PracticeDesk.sol:PracticePartner', args: one(netroom) })),
  ...(openBook ? [{ address: openBook.address, name: 'src/practice/OpenBook.sol:OpenBook', args: openBook.args.slice(2), input: input('verify-input-openbook') }] : []),
];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = false;

const SOURCIFY = 'https://sourcify.dev/server/v2';
async function sourcify({ address, name, input: { compilerVersion, stdJsonInput } = ours }) {
  const known = await fetch(`${SOURCIFY}/contract/${network.viem.id}/${address}`).then((r) => r.json()).catch(() => ({}));
  if (known.match === 'exact_match') return 'already verified';
  const answer = await fetch(`${SOURCIFY}/verify/${network.viem.id}/${address}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stdJsonInput, compilerVersion, contractIdentifier: name }),
  });
  const { verificationId, message } = await answer.json();
  if (!verificationId) throw new Error(message ?? `HTTP ${answer.status}`);
  for (let i = 0; i < 40; ++i) {
    await wait(3_000);
    const job = await fetch(`${SOURCIFY}/verify/${verificationId}`).then((r) => r.json());
    if (job.isJobCompleted) {
      if (job.error) throw new Error(job.error.message ?? job.error.customCode);
      return job.contract.match;
    }
  }
  throw new Error('Sourcify is still working on it. Run this again later.');
}

const ETHERSCAN = `https://api.etherscan.io/v2/api?chainid=${network.viem.id}`;
async function bscscan({ address, name, args, input: { compilerVersion, stdJsonInput } = ours }) {
  const call = async (fields) =>
    (await fetch(ETHERSCAN, { method: 'POST', body: new URLSearchParams({ apikey: process.env.ETHERSCAN_API_KEY, module: 'contract', ...fields }) })).json();
  const sent = await call({
    action: 'verifysourcecode',
    codeformat: 'solidity-standard-json-input',
    sourceCode: JSON.stringify(stdJsonInput),
    contractaddress: address,
    contractname: name,
    compilerversion: `v${compilerVersion}`,
    constructorArguements: args, // the API really spells it this way
  });
  if (/already verified/i.test(sent.result)) return 'already verified';
  if (sent.status !== '1') throw new Error(sent.result);
  for (let i = 0; i < 20; ++i) {
    await wait(5_000);
    const { result } = await call({ action: 'checkverifystatus', guid: sent.result });
    if (/pass|already/i.test(result)) return result;
    if (!/pending/i.test(result)) throw new Error(result);
  }
  throw new Error('BscScan is still working on it. Run this again later.');
}

for (const target of targets) {
  for (const [where, run] of [['Sourcify', sourcify], ...(process.env.ETHERSCAN_API_KEY ? [['BscScan', bscscan]] : [])]) {
    try {
      console.log(`${target.name.split(':')[1].padEnd(16)} ${target.address} ${where}: ${await run(target)}`);
    } catch (error) {
      failed = true;
      console.log(`${target.name.split(':')[1].padEnd(16)} ${target.address} ${where} FAILED: ${error.message}`);
    }
  }
}
process.exit(failed ? 1 : 0);
