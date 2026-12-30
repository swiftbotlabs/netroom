// Deploys the open book: the debts from the start page in an ordinary contract, for the comparison on /break-in.
// Netroom itself is not touched. It costs well under a million gas, once.
//   node deploy-open-book.mjs local
//   NETROOM_KEY_FILE=/path/to/key node deploy-open-book.mjs bscTestnet
import { encodeAbiParameters, numberToHex } from 'viem';
import { EXAMPLE } from '../app/src/lib/exampleDebts.ts';
import { artifact, connect, deploymentPath, loadAccount, pickNetwork, readDeployment, writeJson } from './lib.mjs';

const network = pickNetwork();
const deployment = readDeployment(network);
if (deployment.openBook) {
  console.log(`Already deployed at ${deployment.openBook.address}. Remove "openBook" from ${deploymentPath(network)} to do it again.`);
  process.exit(0);
}
const { abi, bytecode } = artifact('OpenBook');
const { publicClient, walletClient, account } = await connect(network, loadAccount(network));
const debts = EXAMPLE.flat().map((dollars) => BigInt(dollars) * 1_000_000n);

const hash = await walletClient.deployContract({ abi, bytecode, args: [debts] });
const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
if (receipt.status !== 'success') throw new Error(`Deploying OpenBook reverted: ${hash}`);
const address = receipt.contractAddress;
console.log(`OpenBook ${address}, ${receipt.gasUsed} gas, ${hash}`);

// Read it back the way the website does: from storage, not through a function of the contract.
for (const [slot, debt] of debts.entries()) {
  const stored = await publicClient.getStorageAt({ address, slot: numberToHex(slot), blockNumber: receipt.blockNumber });
  if (BigInt(stored ?? 0) !== debt) throw new Error(`Slot ${slot} holds ${stored}, expected ${debt}`);
}
const [owed, paid] = await publicClient.readContract({ address, abi, functionName: 'totals', blockNumber: receipt.blockNumber });
console.log(`Read ${debts.length} slots back, all as entered. ${owed / 1_000_000n} owed, ${paid / 1_000_000n} would settle it.`);

writeJson(deploymentPath(network), {
  ...deployment,
  openBook: { address, hash, gas: Number(receipt.gasUsed), block: Number(receipt.blockNumber), args: encodeAbiParameters(abi.find((x) => x.type === 'constructor').inputs, [debts]) },
});
console.log(`Wrote ${deploymentPath(network)}`);
process.exit(0);
