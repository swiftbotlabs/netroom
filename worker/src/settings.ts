import { isHex, parseEther, size, type Hex } from 'viem';
import type { InviteTable } from './table';
import type { GasTap } from './tap';

export interface Env {
  ASSETS: Fetcher;
  TAP: DurableObjectNamespace<GasTap>;
  TABLE: DurableObjectNamespace<InviteTable>;
  /** Private key of the wallet that pays for the drips. A secret: never in wrangler.jsonc, never logged. */
  GAS_KEY?: string;
  RPC_URLS: string;
  CHAIN_ID: string;
  DRIP_BNB: string;
  ENOUGH_BNB: string;
  RESERVE_BNB: string;
  DRIPS_PER_ADDRESS: string;
  DRIPS_PER_IP_PER_DAY: string;
  DRIPS_PER_DAY: string;
}

export interface Settings {
  key: Hex;
  rpcUrls: string[];
  chainId: number;
  drip: bigint;
  enough: bigint;
  reserve: bigint;
  perAddress: number;
  perIpPerDay: number;
  perDay: number;
}

/** BSC testnet, and the chain in ../dev. The tap hands out coins, so it must never run on a real network. */
const TEST_CHAINS = [97, 31337];

/** Throws with a sentence for the operator. The sentence never contains the key. */
export function readSettings(env: Env): Settings {
  const chainId = count(env, 'CHAIN_ID');
  if (!TEST_CHAINS.includes(chainId)) throw new Error('CHAIN_ID is not a test network.');
  const rpcUrls = (env.RPC_URLS ?? '').split(',').map((url) => url.trim()).filter(Boolean);
  if (!rpcUrls.length) throw new Error('RPC_URLS is empty.');
  return {
    key: readKey(env.GAS_KEY),
    rpcUrls,
    chainId,
    drip: amount(env, 'DRIP_BNB'),
    enough: amount(env, 'ENOUGH_BNB'),
    reserve: amount(env, 'RESERVE_BNB'),
    perAddress: count(env, 'DRIPS_PER_ADDRESS'),
    perIpPerDay: count(env, 'DRIPS_PER_IP_PER_DAY'),
    perDay: count(env, 'DRIPS_PER_DAY'),
  };
}

function readKey(secret: string | undefined): Hex {
  const text = secret?.trim();
  if (!text) throw new Error('The secret GAS_KEY is not set.');
  const key = (text.startsWith('0x') ? text : `0x${text}`) as Hex;
  if (!isHex(key) || size(key) !== 32) throw new Error('The secret GAS_KEY is not a private key.');
  return key;
}

function count(env: Env, name: 'CHAIN_ID' | 'DRIPS_PER_ADDRESS' | 'DRIPS_PER_IP_PER_DAY' | 'DRIPS_PER_DAY') {
  const value = Number(env[name]);
  if (!env[name] || !Number.isSafeInteger(value) || value < 0) throw new Error(`${name} is not a whole number.`);
  return value;
}

function amount(env: Env, name: 'DRIP_BNB' | 'ENOUGH_BNB' | 'RESERVE_BNB') {
  if (!/^\d+(\.\d{1,18})?$/.test(env[name] ?? '')) throw new Error(`${name} is not an amount.`);
  return parseEther(env[name]);
}
