// Deploys Netroom and the practice desk.
//   node deploy.mjs local
//   NETROOM_KEY_FILE=/path/to/key node deploy.mjs bscTestnet
import { formatEther } from 'viem';
import { artifact, connect, deploymentPath, loadAccount, pickNetwork, sender, writeJson } from './lib.mjs';

const network = pickNetwork();
const account = loadAccount(network);
const clients = await connect(network, account);
const { publicClient, walletClient } = clients;
console.log(`Deploying to ${network.name} (${network.viem.id}) from ${account.address}`);
console.log(`Balance ${formatEther(await publicClient.getBalance({ address: account.address }))} ${network.viem.nativeCurrency.symbol}`);

const steps = [];
async function deploy(name, args = []) {
  const { abi, bytecode } = artifact(name);
  const hash = await walletClient.deployContract({ abi, bytecode, args });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== 'success') throw new Error(`Deploying ${name} reverted: ${hash}`);
  steps.push({ step: `deploy ${name}`, hash, gas: Number(receipt.gasUsed), block: Number(receipt.blockNumber) });
  console.log(`${name.padEnd(34)} ${String(receipt.gasUsed).padStart(9)} gas  ${receipt.contractAddress}`);
  return receipt.contractAddress;
}

let { usdc, token } = network;
if (!token) {
  usdc = await deploy('TestUSDC');
  token = await deploy('TestConfidentialUSDC', [usdc]);
}

// Make sure the token is what we think it is before anything points at it for good.
const wrapper = artifact('TestConfidentialUSDC').abi;
const [decimals, underlying] = await Promise.all([
  publicClient.readContract({ address: token, abi: wrapper, functionName: 'decimals' }),
  publicClient.readContract({ address: token, abi: wrapper, functionName: 'underlying' }),
]);
if (decimals !== 6 || underlying.toLowerCase() !== usdc.toLowerCase()) throw new Error('Unexpected token');

const netroom = await deploy('Netroom', [token]);
const desk = await deploy('PracticeDesk', [netroom]);

const { send } = sender(clients, steps);
await send('refill practice desk', { address: desk, abi: artifact('PracticeDesk').abi, functionName: 'refill' });

const deployment = {
  network: network.name,
  chainId: network.viem.id,
  netroom,
  practiceDesk: desk,
  token,
  usdc,
  deployedAt: new Date().toISOString(),
  deployer: account.address,
  steps,
};
writeJson(deploymentPath(network), deployment);
console.log(`\nWrote ${deploymentPath(network)}`);
process.exit(0);
