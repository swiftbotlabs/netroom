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

export interface Wallet {
  /** `guest`: a throwaway key kept in this browser. `browser`: an installed wallet such as MetaMask. */
  kind: 'guest' | 'browser';
  name: string;
  address: Address;
  client: WalletClient;
}

const transport = fallback(
  RPC_URLS.map((url) => http(url, { retryCount: 2, timeout: 15_000 })),
  { rank: false },
);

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
  const account = privateKeyToAccount(key);
  remember('guest');
  return {
    kind: 'guest',
    name: 'Guest wallet',
    address: account.address,
    client: createWalletClient({ account, chain, transport }),
  };
}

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
