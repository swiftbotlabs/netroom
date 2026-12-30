import { defineChain, type Address, type Hex } from 'viem';
import { bscTestnet, hardhat } from 'viem/chains';

export interface Deployment {
  network: string;
  chainId: number;
  netroom: Address;
  practiceDesk: Address;
  token: Address;
  usdc: Address;
  deployedAt: string;
  /** Added later by scripts/deploy-open-book.mjs. */
  openBook?: { address: Address; hash: Hex };
}

/** `vite --mode devchain` talks to the chain in ../dev. Everything else talks to BSC testnet. */
export const LOCAL = import.meta.env.MODE === 'devchain';

// Written by scripts/deploy.mjs. The glob keeps the build working before the first deployment.
const files = import.meta.glob<Deployment>('../../../deployments/{local,bscTestnet}.json', {
  eager: true,
  import: 'default',
});
export const deployment: Deployment | undefined =
  files[`../../../deployments/${LOCAL ? 'local' : 'bscTestnet'}.json`];

export const chain = LOCAL ? hardhat : defineChain({ ...bscTestnet, blockExplorers: { default: { name: 'BscScan', url: 'https://testnet.bscscan.com' } } });

/** Tried in order; each one is offered the same signed transaction (see nodes.ts). */
// bnbchain.org first: on 2026-12-27 publicnode's own txpool was at its cap and refused every send, and it also
// serves no receipts for transactions a few days old.
export const RPC_URLS = LOCAL
  ? ['http://127.0.0.1:8545']
  : ['https://bsc-testnet.bnbchain.org', 'https://bsc-testnet-rpc.publicnode.com', 'https://97.rpc.thirdweb.com'];

export const txUrl = (hash: string) => (LOCAL ? undefined : `https://testnet.bscscan.com/tx/${hash}`);
export const addressUrl = (address: string) => (LOCAL ? undefined : `https://testnet.bscscan.com/address/${address}`);

export const REPO = 'https://github.com/swiftbotlabs/netroom';

/** cUSDC and USDC both have six decimals. */
export const UNIT = 1_000_000n;
