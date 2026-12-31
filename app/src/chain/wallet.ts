import {
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  getAddress,
  http,
  numberToHex,
  type Address,
  type EIP1193Provider,
  type PublicClient,
  type WalletClient,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { chain, LOCAL, RPC_URLS } from './config';
import { shouldThrow } from './nodes';

export interface Wallet {
  /** `guest`: a throwaway key kept in this browser. `browser`: an installed wallet such as MetaMask. */
  kind: 'guest' | 'browser';
  name: string;
  address: Address;
  client: WalletClient;
}

// `shouldThrow`: a node that has no room for a transaction is passed over for the next one, which is offered the
// same signed bytes; anything the transaction itself is refused for still stops here. Without it one full txpool
// on the first node ends every play.
export const transport = fallback(
  RPC_URLS.map((url) => http(url, { retryCount: 2, timeout: 15_000 })),
  { rank: false, shouldThrow },
);

/**
 * The first node that answers, for the one caller that cannot take a list: Zama's SDK is given a single RPC URL.
 * Asking each node in turn for its chain id costs one small request and keeps a node whose queue is full, or
 * which has stopped answering, from looking to a visitor like an outage of Zama's own service.
 */
let picked: Promise<string> | undefined;
export function nodeUrl(): Promise<string> {
  picked ??= (async () => {
    for (const url of RPC_URLS) {
      try {
        const answer = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
          signal: AbortSignal.timeout(4_000),
        });
        const body = (await answer.json()) as { result?: string };
        if (answer.ok && Number(body.result) === chain.id) return url;
      } catch {
        // the next one
      }
    }
    throw new NoNodeAnswered();
  })();
  picked.catch(() => (picked = undefined));
  return picked;
}

/** No BSC testnet node answered. Said in those words, because it is not Zama's service that is down. */
export class NoNodeAnswered extends Error {
  readonly code = 'NO_NODE';
  constructor() {
    super('No BSC testnet node answered. The network, not Zama, is the problem.');
  }
}

export const publicClient: PublicClient = createPublicClient({
  chain,
  transport,
  pollingInterval: LOCAL ? 250 : 750,
}) as PublicClient;

// ------------------------------------------------------------------------------------------------
// Guest wallet
// ------------------------------------------------------------------------------------------------

const GUEST_KEY = 'netroom.guest.key';
const LAST_KIND = 'netroom.wallet.kind';

function guestKey(create: boolean): `0x${string}` | undefined {
  try {
    const saved = localStorage.getItem(GUEST_KEY);
    if (saved && /^0x[0-9a-f]{64}$/.test(saved)) return saved as `0x${string}`;
    if (!create) return undefined;
    const key = generatePrivateKey();
    localStorage.setItem(GUEST_KEY, key);
    return key;
  } catch {
    // Private browsing may forbid storage. The wallet then lasts as long as the page.
    return create ? generatePrivateKey() : undefined;
  }
}

export function openGuest(create = true): Wallet | undefined {
  const key = guestKey(create);
  if (!key) return undefined;
  remember('guest');
  return walletFrom(key);
}

function walletFrom(key: `0x${string}`): Wallet {
  const account = privateKeyToAccount(key);
  return { kind: 'guest', name: 'Guest wallet', address: account.address, client: createWalletClient({ account, chain, transport }) };
}

// Practice firms that this browser plays, so that a room can be tried with fewer people than it needs.
const STAND_INS = 'netroom.standins';
function standInKeys(): `0x${string}`[] {
  try {
    return JSON.parse(localStorage.getItem(STAND_INS) ?? '[]');
  } catch {
    return [];
  }
}
export function newStandIn(): Wallet {
  const key = generatePrivateKey();
  localStorage.setItem(STAND_INS, JSON.stringify([...standInKeys(), key].slice(-20)));
  return walletFrom(key);
}
export const standIns = () => standInKeys().map(walletFrom);

export function forgetGuest() {
  try {
    localStorage.removeItem(GUEST_KEY);
  } catch {
    /* nothing to forget */
  }
}

// ------------------------------------------------------------------------------------------------
// Installed wallets (EIP-6963, with window.ethereum as a fallback)
// ------------------------------------------------------------------------------------------------

export interface InstalledWallet {
  id: string;
  name: string;
  icon?: string;
  provider: EIP1193Provider;
}

const installed = new Map<string, InstalledWallet>();

if (typeof window !== 'undefined') {
  window.addEventListener('eip6963:announceProvider', (event) => {
    const { info, provider } = (event as CustomEvent).detail ?? {};
    if (info?.uuid && provider) {
      installed.set(info.uuid, { id: info.rdns ?? info.uuid, name: info.name, icon: info.icon, provider });
    }
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
}

export function installedWallets(): InstalledWallet[] {
  const list = [...installed.values()];
  const legacy = (window as { ethereum?: EIP1193Provider }).ethereum;
  if (!list.length && legacy) list.push({ id: 'injected', name: 'Browser wallet', provider: legacy });
  return list;
}

export async function connectInstalled(choice: InstalledWallet, prompt = true): Promise<Wallet | undefined> {
  const accounts = (await choice.provider.request({
    method: prompt ? 'eth_requestAccounts' : 'eth_accounts',
  } as never)) as string[];
  if (!accounts[0]) return undefined;
  const address = getAddress(accounts[0]);
  if (prompt) await useRightChain(choice.provider);
  remember(choice.id);
  return {
    kind: 'browser',
    name: choice.name,
    address,
    client: createWalletClient({ account: address, chain, transport: custom(choice.provider) }),
  };
}

async function useRightChain(provider: EIP1193Provider) {
  const chainId = numberToHex(chain.id);
  const current = (await provider.request({ method: 'eth_chainId' })) as string;
  if (Number(current) === chain.id) return;
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch (error) {
    if ((error as { code?: number }).code !== 4902) throw error;
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId,
          chainName: chain.name,
          nativeCurrency: chain.nativeCurrency,
          rpcUrls: RPC_URLS,
          blockExplorerUrls: chain.blockExplorers ? [chain.blockExplorers.default.url] : undefined,
        },
      ],
    });
  }
}

// ------------------------------------------------------------------------------------------------

function remember(kind: string) {
  try {
    localStorage.setItem(LAST_KIND, kind);
  } catch {
    /* the visitor will be asked again next time */
  }
}

export function disconnect() {
  try {
    localStorage.removeItem(LAST_KIND);
  } catch {
    /* nothing stored */
  }
}

/** Reopens whatever the visitor used last, without a prompt. */
export async function reopen(): Promise<Wallet | undefined> {
  let kind: string | null = null;
  try {
    kind = localStorage.getItem(LAST_KIND);
  } catch {
    return undefined;
  }
  if (kind === 'guest') return openGuest(false);
  if (!kind) return undefined;
  const match = installedWallets().find((w) => w.id === kind);
  return match ? connectInstalled(match, false).catch(() => undefined) : undefined;
}
