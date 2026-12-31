// The only file that talks to Zama's SDK. It is loaded on demand, because it is large and the landing
// page does not need it.
import { createWalletClient, parseAbi, type Address, type Hex } from 'viem';
import type { ZamaSDK } from '@zama-fhe/sdk';
import { chain, deployment, LOCAL } from './config';
import { nodeUrl, publicClient, transport, type Wallet } from './wallet';

// Timestamped trace of the waiting path: entered / each poll / each relayer attempt / the cap firing / returned / threw.
// On by default in devchain, and on live only with ?nrdebug=1 in the URL (so one instrumented run can be traced without
// changing anything for normal visitors). It prints handles (public on-chain ids) and status only — never a decrypted
// value, signature or key.
const NRDEBUG = (() => { try { return LOCAL || /[?&]nrdebug=1\b/.test(globalThis.location?.search ?? ''); } catch { return LOCAL; } })();
export const DBG = (...a: unknown[]) => { if (NRDEBUG) console.info('[NR]', new Date().toISOString().slice(11, 23), ...a); };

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

/** `owner` is the only address that can use the result. It is the wallet, unless that enters debts for a practice firm. */
export async function encryptAmounts(wallet: Wallet, amounts: bigint[], owner: Address = wallet.address): Promise<{ handles: Hex[]; proof: Hex }> {
  const sdk = await sdkFor(wallet);
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: amounts.map((value) => ({ value, type: 'euint64' as const })),
    contractAddress: deployment!.netroom,
    userAddress: owner,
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

export const isEmpty = (handle: Hex) => BigInt(handle) === 0n;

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

/** Reads values that a room chose to publish, with the signatures that prove them. Needs no wallet. */
/** How long we keep asking for a public value, how long we wait between tries, and — important — how long any ONE
 *  request gets before we give up on it and ask again. A silent request must not use up the whole patience: the
 *  measured fix (see readPublic) is a fresh request about twenty seconds later, so one try is capped well under that. */
export const TOTALS_PATIENCE = 2 * 60_000;   // a sensible cap; the background poller is the backstop beyond it
export const TOTALS_RETRY = 3_000;           // snappy re-reads: catch a node catching up to the settle block, or a relayer briefly not ready
// One request's cap. Zama's public-decrypt job can run ~30 s; a live round finished only 2.5 s after the old 25 s cut it
// off, wasting a whole attempt. 40 s lets the SDK's own polling of the job finish, and PATIENCE still leaves room for 2+
// full attempts ((40+3) * 2 < 120).
export const TOTALS_TRY_TIMEOUT = 40_000;

/** Retry-worthy: the relayer has not opened the value yet, OR a node is still behind the settle block (CHAIN_LAG) so we
 *  do not yet have this settlement's handles. Asking again a little later is what works; it is not an error of ours. */
function notReadyYet(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code ?? '');
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /DECRYPT|PROPAGAT|RELAYER|TIMEOUT|CHAIN_LAG/i.test(code) || /readiness|not ready|timed? ?out|gateway|relayer/i.test(message);
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * The two public totals, with their proof. Asks again with a fresh request while the relayer is not ready.
 *
 * Measured on the live site on 2026-12-27: of eleven settled rooms, three showed no totals because one request
 * timed out and the page stopped asking; a new request twenty seconds later read them at once each time. One
 * request is therefore not enough to say the value cannot be read, and a visitor who sees nothing has no way to
 * know that waiting would have been all it took.
 */
/**
 * Ask a relayer read again and again while it answers "not ready", until it works or `patience` runs out. Two caps
 * matter: each SINGLE request is given only `tryTimeout`, so one silent request can't use up the whole patience (the
 * measured fix was a fresh request ~20 s later); and the whole thing gives up after `patience`. Exported for its test.
 */
export async function pollReady<T>(once: () => Promise<T>, patience: number = TOTALS_PATIENCE, tryTimeout: number = TOTALS_TRY_TIMEOUT, retry: number = TOTALS_RETRY): Promise<T> {
  const until = Date.now() + patience;
  for (let attempt = 1; ; attempt++) {
    const aStart = Date.now();
    try {
      DBG('pollReady attempt', attempt);
      const r = await Promise.race([
        once(),
        wait(tryTimeout).then<never>(() => { throw Object.assign(new Error('the relayer did not answer this request in time'), { code: 'RELAYER_TIMEOUT' }); }),
      ]);
      DBG('pollReady OK attempt', attempt, 'after', Date.now() - aStart, 'ms');
      return r;
    } catch (error) {
      const nr = notReadyYet(error);
      const code = (error as { code?: unknown })?.code;
      DBG('pollReady catch attempt', attempt, 'after', Date.now() - aStart, 'ms', code === 'RELAYER_TIMEOUT' ? '[25s CAP FIRED]' : '', 'notReady=', nr, 'code=', String(code ?? ''), 'msg=', error instanceof Error ? error.message.slice(0, 80) : String(error).slice(0, 80));
      if (!nr || Date.now() + retry >= until) { DBG('pollReady THROW'); throw error; }
      if (LOCAL) console.warn(`not ready, asking again (attempt ${attempt})`, error);
      await wait(retry);
    }
  }
}

export async function readPublic(handles: Hex[], patience: number = TOTALS_PATIENCE): Promise<{ values: Clear[]; proof: Hex }> {
  // Never ask Zama with an empty handle. Right after a settlement a node that lags a block returns the room with its
  // sealed totals still zero; the relayer SDK rejects those client-side (no request goes out), which used to be shown
  // as "Zama can't open sealed values" — blaming Zama for what is really the chain catching up. Say so, and let the
  // caller re-read the room and try again.
  DBG('readPublic enter empty=', handles.some(isEmpty), 'handles=', handles.map((h) => h.slice(0, 10)).join(','));
  if (handles.some(isEmpty)) { DBG('readPublic THROW CHAIN_LAG'); throw Object.assign(new Error('the sealed totals are not on chain yet'), { code: 'CHAIN_LAG' }); }
  const { clearValues, decryptionProof } = await pollReady(async () => {
    const sdk = await sdkFor();
    DBG('readPublic -> decryptPublicValues call');
    return sdk.decryption.decryptPublicValues(handles);
  }, patience) as { clearValues: Record<Hex, unknown>; decryptionProof: Hex };
  DBG('readPublic done');
  return { values: handles.map((h) => clearValues[h] as Clear), proof: decryptionProof as Hex };
}

/**
 * Read a settlement's public totals and prove them. The sealed gross/net handles are OVERWRITTEN by the settle tx
 * (Netroom.settle does `room.gross = FHE.select(...)`), while settledOk is not — so a node still behind that tx returns
 * the right settledOk but the PRE-settle gross/net, which are not publicly decryptable and fail client-side with
 * DECRYPTION_FAILED. `readSealed` must therefore return the handles only from a node that has the settle block, and
 * throw CHAIN_LAG until one does; we re-read it on EVERY attempt, so no loop can hold on to stale handles. `decrypt` is
 * injectable for tests; by default it asks Zama's relayer.
 */
export async function publishTotals(
  readSealed: () => Promise<Hex[]>,
  patience: number = TOTALS_PATIENCE,
  decrypt: (handles: Hex[]) => Promise<unknown> = async (h) => (await sdkFor()).decryption.decryptPublicValues(h),
): Promise<{ values: Clear[]; proof: Hex }> {
  let handles: Hex[] = [];
  const { clearValues, decryptionProof } = await pollReady(async () => {
    handles = await readSealed();   // fresh, confirmed post-settle handles each attempt — never the stale ones
    if (handles.some(isEmpty)) throw Object.assign(new Error('the sealed totals are not on chain yet'), { code: 'CHAIN_LAG' });
    DBG('publishTotals -> decrypt', handles.map((h) => h.slice(0, 10)).join(','));
    return decrypt(handles);
  }, patience) as { clearValues: Record<Hex, unknown>; decryptionProof: Hex };
  return { values: handles.map((h) => clearValues[h] as Clear), proof: decryptionProof as Hex };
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
