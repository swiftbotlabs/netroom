// Shared set-up for the deploy and round-trip scripts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bsc as bscMainnetViem, bscTestnet as bscViem, hardhat as hardhatViem } from 'viem/chains';
import { ZamaSDK, cleartext, memoryStorage } from '@zama-fhe/sdk';
import { bscTestnet as bscFhe, hardhat as hardhatFhe } from '@zama-fhe/sdk/chains';
import { createConfig } from '@zama-fhe/sdk/viem';

const here = fileURLToPath(new URL('.', import.meta.url));
export const root = `${here}../`;

export const NETWORKS = {
  local: { viem: hardhatViem, rpc: 'http://127.0.0.1:8545', file: 'local.json' },
  bscTestnet: {
    viem: bscViem,
    rpc: process.env.BSC_TESTNET_RPC || 'https://bsc-testnet-rpc.publicnode.com',
    file: 'bscTestnet.json',
    // Zama's official mock pair: https://docs.zama.org/protocol/protocol-apps/addresses/testnet
    usdc: '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC',
    token: '0xbD875FBC6048461f703691793049Da082CeF9e78',
  },
};

// A local copy of BSC testnet (anvil --fork-url ...), to rehearse against Zama's real contracts for free.
// Encryption uses Zama's live relayer. Decryption can't work here, because Zama never sees the copy.
NETWORKS.fork = { ...NETWORKS.bscTestnet, rpc: 'http://127.0.0.1:8546', file: 'fork.json' };

// The same for BNB mainnet, where Zama's contracts are live too. It uses our own test token, because no
// confidential token is listed there yet.
NETWORKS.mainnetFork = { viem: bscMainnetViem, rpc: 'http://127.0.0.1:8547', file: 'mainnetFork.json' };
const REHEARSALS = ['local', 'fork', 'mainnetFork'];

export function pickNetwork() {
  const name = process.argv[2];
  if (!NETWORKS[name]) {
    console.error(`Usage: node ${process.argv[1].split('/').pop()} <${Object.keys(NETWORKS).join('|')}>`);
    process.exit(2);
  }
  return { name, ...NETWORKS[name] };
}

export const artifact = (name) => JSON.parse(readFileSync(`${here}artifacts/${name}.json`, 'utf8'));

export const deploymentPath = (network) => `${root}deployments/${network.file}`;
export function readDeployment(network) {
  const path = deploymentPath(network);
  if (!existsSync(path)) throw new Error(`No deployment at ${path}. Run deploy.mjs first.`);
  return JSON.parse(readFileSync(path, 'utf8'));
}
export function writeJson(path, value) {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2)}\n`);
}

/** The key is read from a file so that it never shows up in the shell history or in this script's output. */
export function loadAccount(network) {
  if (REHEARSALS.includes(network.name)) {
    // The first well-known Hardhat test key. Never use it on a public chain.
    return privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
  }
  const file = process.env.NETROOM_KEY_FILE;
  if (!file) throw new Error('Set NETROOM_KEY_FILE to a file that holds the private key (0x..., one line).');
  const key = readFileSync(file, 'utf8').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('NETROOM_KEY_FILE does not hold a 0x private key.');
  return privateKeyToAccount(key);
}

export const freshAccount = () => privateKeyToAccount(generatePrivateKey());

export async function connect(network, account) {
  const transport = http(network.rpc, { retryCount: 4, timeout: 30_000 });
  const publicClient = createPublicClient({ chain: network.viem, transport });
  const walletClient = createWalletClient({ account, chain: network.viem, transport });
  const id = await publicClient.getChainId();
  if (id !== network.viem.id) throw new Error(`RPC answers for chain ${id}, expected ${network.viem.id}`);
  return { account, publicClient, walletClient };
}

const DOMAIN = parseAbi([
  'function eip712Domain() view returns (bytes1, string, string, uint256, address, bytes32, uint256[])',
]);

/** The SDK's Hardhat preset does not match the domains of the node's own contracts, so read them. */
export async function localFheChain(publicClient, preset = hardhatFhe) {
  const read = (address) => publicClient.readContract({ address, abi: DOMAIN, functionName: 'eip712Domain' });
  const [kms, input] = await Promise.all([
    read(preset.kmsContractAddress),
    read(preset.inputVerifierContractAddress),
  ]);
  return {
    ...preset,
    gatewayChainId: Number(kms[3]),
    verifyingContractAddressDecryption: kms[4],
    verifyingContractAddressInputVerification: input[4],
  };
}

export async function fheSdk(network, clients) {
  if (network.name === 'local') {
    const chain = await localFheChain(clients.publicClient);
    return new ZamaSDK(createConfig({ chains: [chain], ...clients, storage: memoryStorage, relayers: { [chain.id]: cleartext() } }));
  }
  const { node } = await import('@zama-fhe/sdk/node');
  const chain = { ...bscFhe, network: network.rpc };
  return new ZamaSDK(createConfig({ chains: [chain], ...clients, storage: memoryStorage, relayers: { [chain.id]: node() } }));
}

/** Sends a transaction, waits for it, fails loudly if it reverted, and keeps gas and hash for the log. */
export function sender(clients, log = []) {
  const send = async (label, request) => {
    const { request: ready } = await clients.publicClient.simulateContract({ account: clients.account, ...request });
    // Other members act at the same time, and the last one to pay in does the most work, so leave room.
    const estimate = await clients.publicClient.estimateContractGas({ account: clients.account, ...request });
    const roomy = (estimate * 13n) / 10n + (request.functionName === 'fund' ? 1_500_000n : 50_000n);
    const hash = await clients.walletClient.writeContract({ ...ready, gas: roomy < 16_777_216n ? roomy : 16_777_216n });
    const receipt = await clients.publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (receipt.status !== 'success') throw new Error(`${label} reverted: ${hash}`);
    log.push({ step: label, hash, gas: Number(receipt.gasUsed), block: Number(receipt.blockNumber) });
    console.log(`${label.padEnd(34)} ${String(receipt.gasUsed).padStart(9)} gas  ${hash}`);
    return receipt;
  };
  return { send, log };
}
