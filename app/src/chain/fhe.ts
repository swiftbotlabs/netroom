// The only file that talks to Zama's SDK. It is loaded on demand, because it is large and the landing
// page does not need it.
import { createWalletClient, parseAbi, type Address, type Hex } from 'viem';
import type { ZamaSDK } from '@zama-fhe/sdk';
import { chain, deployment, LOCAL } from './config';
import { nodeUrl, publicClient, transport, type Wallet } from './wallet';

/** How long to wait for Zama's relayer before telling the visitor that it is not answering. */
const RELAYER_PATIENCE = 60_000;

let current: { address?: Address; sdk: Promise<ZamaSDK> } | undefined;

async function build(wallet?: Wallet): Promise<ZamaSDK> {
  const [{ ZamaSDK, cleartext }, { createConfig }, { bscTestnet, hardhat }] = await Promise.all([
    import('@zama-fhe/sdk'),
    import('@zama-fhe/sdk/viem'),
    import('@zama-fhe/sdk/chains'),
  ]);
  // The SDK insists on a wallet client. For a visitor without a wallet it gets one that has no account.
  const walletClient = wallet?.client ?? createWalletClient({ chain, transport });
  const clients = { publicClient, walletClient };
  // Different versions of viem's types don't always line up between packages; the objects do.
  const make = (options: object) => new ZamaSDK(createConfig({ ...clients, ...options } as never));

  if (LOCAL) {
    // The preset's signing domains differ from the local node's contracts, so read them there.
    const abi = parseAbi([
      'function eip712Domain() view returns (bytes1, string, string, uint256, address, bytes32, uint256[])',
    ]);
    const domain = (address: Address) => publicClient.readContract({ address, abi, functionName: 'eip712Domain' });
    const [kms, input] = await Promise.all([
      domain(hardhat.kmsContractAddress as Address),
      domain(hardhat.inputVerifierContractAddress as Address),
    ]);
    const local = {
      ...hardhat,
      gatewayChainId: Number(kms[3]),
      verifyingContractAddressDecryption: kms[4],
      verifyingContractAddressInputVerification: input[4],
    };
    return make({ chains: [local], relayers: { [local.id]: cleartext() } });
  }

  const { web } = await import('@zama-fhe/sdk/web');
  // The SDK takes one URL, so it gets the first node that answers rather than the first in the list.
  const bsc = { ...bscTestnet, network: await nodeUrl() };
  return make({ chains: [bsc], relayers: { [bsc.id]: web({ timeout: RELAYER_PATIENCE }) } });
}

export function sdkFor(wallet?: Wallet): Promise<ZamaSDK> {
  if (!current || (wallet && current.address !== wallet.address)) {
    const sdk = build(wallet);
    current = { address: wallet?.address, sdk };
    sdk.catch(() => (current = undefined));
  }
  return current.sdk;
}

/** Downloads the encryption key and starts the worker, so that the first real encryption is quick. */
export async function warmUp(wallet: Wallet) {
  try {
    await encryptAmounts(wallet, [0n]);
  } catch {
    /* the real encryption will report the problem */
  }
}

export async function encryptAmounts(wallet: Wallet, amounts: bigint[]): Promise<{ handles: Hex[]; proof: Hex }> {
  const sdk = await sdkFor(wallet);
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: amounts.map((value) => ({ value, type: 'euint64' as const })),
    contractAddress: deployment!.netroom,
    userAddress: wallet.address,
  });
  return { handles: encryptedValues as Hex[], proof: inputProof as Hex };
}

/**
 * A permit is dated by this browser's clock and checked against the latest block, which can be a few seconds
 * behind. So a read that fails at once is tried again. A slow failure is not: that is the relayer.
 */
async function patiently<T>(work: () => Promise<T>, tries = 4): Promise<T> {
  const started = Date.now();
  try {
    return await work();
  } catch (error) {
    if (tries <= 1 || /^(SIGNING_REJECTED|DELEGATION_)/.test((error as { code?: string }).code ?? '') || Date.now() - started > 8_000) throw error;
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    return patiently(work, tries - 1);
  }
}

/** Amounts are bigints. Encrypted numbers of 32 bits or less, such as `whoPaid`, arrive as plain numbers. */
export type Clear = bigint | number | boolean;
export type ClearMap = Record<Hex, Clear>;

const isEmpty = (handle: Hex) => BigInt(handle) === 0n;

/** One signature lets this browser read the wallet's own values on both contracts for 30 days. */
export async function allowReading(wallet: Wallet) {
  const sdk = await sdkFor(wallet);
  const contracts = [deployment!.netroom, deployment!.token];
  if (!(await sdk.permits.hasPermit(contracts))) await sdk.permits.grantPermit(contracts);
}

/** Reads values that belong to this wallet. Empty handles are left out of the result. */
export async function readMine(wallet: Wallet, handles: Hex[], contract: Address = deployment!.netroom) {
  const wanted = [...new Set(handles.filter((h) => !isEmpty(h)))];
  if (!wanted.length) return {} as ClearMap;
  await allowReading(wallet);
  const sdk = await sdkFor(wallet);
  return patiently(() =>
    sdk.decryption.decryptValues(wanted.map((encryptedValue) => ({ encryptedValue, contractAddress: contract }))),
  ) as Promise<ClearMap>;
}

/** Reads values of `owner`, who has given this wallet a time-limited view. */
export async function readAsAuditor(wallet: Wallet, owner: Address, handles: Hex[]) {
  const wanted = [...new Set(handles.filter((h) => !isEmpty(h)))];
  if (!wanted.length) return {} as ClearMap;
  const sdk = await sdkFor(wallet);
  return patiently(() =>
    sdk.decryption.delegatedDecryptValues(
      wanted.map((encryptedValue) => ({ encryptedValue, contractAddress: deployment!.netroom })),
      owner,
    ),
  ) as Promise<ClearMap>;
}

/** How long we keep asking for a public value, and how long we wait between tries. */
const TOTALS_PATIENCE = 5 * 60_000;
const TOTALS_RETRY = 12_000;

/** The relayer has not opened the value yet. Asking again a little later is what works; it is not an error of ours. */
function notReadyYet(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code ?? '');
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /DECRYPT|PROPAGAT|RELAYER|TIMEOUT/i.test(code) || /readiness|not ready|timed? ?out|gateway|relayer/i.test(message);
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Reads values that a room chose to publish, with the signatures that prove them. Needs no wallet. Asks again
 * with a fresh request while the relayer is not ready.
 *
 * Measured on the live site on 2026-12-27: of eleven settled rooms, three showed no totals because one request
 * timed out and the page stopped asking; a new request twenty seconds later read them at once each time. One
 * request is therefore not enough to say the value cannot be read, and a visitor who sees nothing has no way to
 * know that waiting would have been all it took.
 */
export async function readPublic(handles: Hex[]): Promise<{ values: Clear[]; proof: Hex }> {
  const until = Date.now() + TOTALS_PATIENCE;
  for (let attempt = 1; ; attempt++) {
    try {
      const sdk = await sdkFor();
      const { clearValues, decryptionProof } = await sdk.decryption.decryptPublicValues(handles);
      return { values: handles.map((h) => clearValues[h] as Clear), proof: decryptionProof as Hex };
    } catch (error) {
      if (!notReadyYet(error) || Date.now() + TOTALS_RETRY >= until) throw error;
      if (LOCAL) console.warn(`totals: attempt ${attempt} not ready, asking again`, error);
      await wait(TOTALS_RETRY);
    }
  }
}

export async function giveView(wallet: Wallet, auditor: Address, until: Date) {
  const sdk = await sdkFor(wallet);
  await sdk.delegations.delegateDecryption({
    contractAddress: deployment!.netroom,
    delegateAddress: auditor,
    expirationDate: until,
  });
}

export async function endView(wallet: Wallet, auditor: Address) {
  const sdk = await sdkFor(wallet);
  await sdk.delegations.revokeDelegation({ contractAddress: deployment!.netroom, delegateAddress: auditor });
}

export async function viewExpiry(owner: Address, auditor: Address): Promise<bigint> {
  const sdk = await sdkFor();
  return sdk.delegations.getExpiry({
    contractAddress: deployment!.netroom,
    delegatorAddress: owner,
    delegateAddress: auditor,
  });
}
