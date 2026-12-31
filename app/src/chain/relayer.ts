// Asks Zama's network to open an encrypted value, over plain HTTPS and without its SDK.
//
// The SDK looks at the access list first and gives up by itself when a value is closed to you. For somebody who
// wants to try to break in that proves little: it would be our page saying no. So this sends the request anyway
// and shows what the network answers. The app and scripts/break-in.mjs both use it, and it imports nothing
// but two type names, so the script runs without the app being installed.
import type { Address, Hex } from 'viem';

export const RELAYER = 'https://relayer.testnet.zama.org';
/** Where the network's key holders expect a signed request to be addressed. From Zama's preset for BSC testnet. */
export const DECRYPTION_DOMAIN = {
  name: 'Decryption',
  version: '1',
  chainId: 10901,
  verifyingContract: '0x5D8BD78e2ea6bbE41f26dFe9fdaEAa349e077478',
} as const;
const HOST_CHAIN = 97;

/**
 * `refused`: the network named this value and said that the asker has no access.
 * `opened`: the network opened it.
 * `allowed`: the network refused the request because of other values in it and did not name this one.
 * `unclear`: anything else, such as a network that is down. That says nothing about the value.
 */
export type Verdict = 'refused' | 'opened' | 'allowed' | 'unclear';

export interface Answer {
  verdicts: Record<Hex, Verdict>;
  /** The values that were opened, as numbers. */
  values: Record<Hex, bigint>;
  /** The key holders' proof for opened values, in the form that Zama's verifier contract takes. */
  proof?: Hex;
  /** The network's own words, or what went wrong on the way. */
  said: string;
  label?: string;
  httpStatus?: number;
  ms: number;
}

interface Reply {
  status?: string;
  result?: { jobId?: string; decryptedValue?: string; signatures?: string[]; extraData?: string };
  error?: { label?: string; message?: string };
}

export interface Options {
  relayer?: string;
  /** How long to wait in all before calling it unclear. */
  patience?: number;
  /** Time between two looks at a running request. */
  every?: number;
  fetch?: typeof fetch;
}

const NO_ACCESS = 'not_allowed_on_host_acl';
const isHandle = (text: string): text is Hex => /^0x[0-9a-f]{64}$/i.test(text);
const with0x = (text: string) => (text.startsWith('0x') ? text : `0x${text}`) as Hex;

/** The values that the network names in a refusal. */
export function namedIn(message: string): Set<string> {
  return new Set([...message.matchAll(/handle=(0x[0-9a-f]{64})/gi)].map((match) => match[1].toLowerCase()));
}

/** Turns the network's last reply into a verdict for every value that was asked for. */
export function judge(handles: Hex[], httpStatus: number, reply: Reply): Omit<Answer, 'ms'> {
  const all = (verdict: Verdict) => Object.fromEntries(handles.map((handle) => [handle, verdict])) as Record<Hex, Verdict>;
  const label = reply.error?.label;
  const said = reply.error?.message ?? reply.status ?? 'No answer';

  if (httpStatus === 200 && reply.status === 'succeeded') {
    const { decryptedValue, signatures = [], extraData = '' } = reply.result ?? {};
    const clear = decryptedValue === undefined ? undefined : with0x(decryptedValue);
    // One 32-byte word for every value, in the order in which they were asked for.
    if (clear === undefined) return { verdicts: all('opened'), values: {}, said, label, httpStatus };
    if (clear.length !== 2 + 64 * handles.length) return { verdicts: all('unclear'), values: {}, said: 'The answer has an unexpected length.', label, httpStatus };
    const values = Object.fromEntries(handles.map((handle, i) => [handle, BigInt(`0x${clear.slice(2 + 64 * i, 66 + 64 * i)}`)])) as Record<Hex, bigint>;
    const strip = (text: string) => text.replace(/^0x/, '');
    const proof = `0x${signatures.length.toString(16).padStart(2, '0')}${signatures.map(strip).join('')}${strip(extraData)}` as Hex;
    return { verdicts: all('opened'), values, proof, said, label, httpStatus };
  }
  if (label === NO_ACCESS) {
    const named = namedIn(said);
    // A refusal that names nothing we asked for is not one we understand.
    if (!handles.some((handle) => named.has(handle.toLowerCase()))) return { verdicts: all('unclear'), values: {}, said, label, httpStatus };
    const verdicts = Object.fromEntries(handles.map((handle) => [handle, named.has(handle.toLowerCase()) ? 'refused' : 'allowed'])) as Record<Hex, Verdict>;
    return { verdicts, values: {}, said, label, httpStatus };
  }
  return { verdicts: all('unclear'), values: {}, said, label, httpStatus };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path: string, body: unknown, handles: Hex[], options: Options): Promise<Answer> {
  const { relayer = RELAYER, patience = 45_000, every = 1_000, fetch: get = fetch } = options;
  const began = Date.now();
  const left = () => patience - (Date.now() - began);
  const done = (answer: Omit<Answer, 'ms'>): Answer => ({ ...answer, ms: Date.now() - began });
  const unclear = (said: string) => done({ verdicts: Object.fromEntries(handles.map((h) => [h, 'unclear'])), values: {}, said });
  if (!handles.length || !handles.every(isHandle)) return unclear('There is nothing to ask for.');

  const ask = async (url: string, init?: RequestInit) => {
    const response = await get(url, { ...init, signal: AbortSignal.timeout(Math.max(1_000, Math.min(20_000, left()))) });
    return { status: response.status, reply: (await response.json()) as Reply };
  };
  try {
    let { status, reply } = await ask(`${relayer}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const job = reply.result?.jobId;
    while (status === 202 && job) {
      if (left() < every) return unclear("Zama's network took the request but did not answer in time.");
      await pause(every);
      ({ status, reply } = await ask(`${relayer}/${path}/${encodeURIComponent(job)}`));
    }
    return done(judge(handles, status, reply));
  } catch (error) {
    return unclear(`Zama's network could not be reached (${error instanceof Error ? error.message : 'unknown error'}).`);
  }
}

/** Asks as anybody can, without a name: "open these for everyone". */
export const askInPublic = (handles: Hex[], options: Options = {}) =>
  request('v2/public-decrypt', { ciphertextHandles: handles, extraData: '0x00' }, handles, options);

const REQUEST_TYPES = {
  UserDecryptRequestVerification: [
    { name: 'publicKey', type: 'bytes' },
    { name: 'contractAddresses', type: 'address[]' },
    { name: 'startTimestamp', type: 'uint256' },
    { name: 'durationDays', type: 'uint256' },
    { name: 'extraData', type: 'bytes' },
  ],
} as const;

/** Anything that can sign the request: a throwaway key or the visitor's wallet. */
export interface Asker {
  address: Address;
  signTypedData: (request: {
    domain: typeof DECRYPTION_DOMAIN;
    types: typeof REQUEST_TYPES;
    primaryType: 'UserDecryptRequestVerification';
    message: { publicKey: Hex; contractAddresses: Address[]; startTimestamp: bigint; durationDays: bigint; extraData: Hex };
  }) => Promise<Hex>;
}

/**
 * Asks in somebody's name, with that somebody's signature: "open these for me".
 *
 * The network answers a permitted request encrypted to `publicKey`. Here that is random bytes with no private key,
 * so this can never read anything, not even what the asker may read. It only finds out where the network says no.
 */
export async function askWithKey(asker: Asker, contract: Address, handles: Hex[], options: Options = {}): Promise<Answer> {
  const publicKey = `0x${Array.from(crypto.getRandomValues(new Uint8Array(800)), (byte) => byte.toString(16).padStart(2, '0')).join('')}` as Hex;
  // A minute back, because the network compares it with the time of the latest block.
  const start = Math.floor(Date.now() / 1000) - 60;
  const message = { publicKey, contractAddresses: [contract], startTimestamp: BigInt(start), durationDays: 1n, extraData: '0x00' as Hex };
  const signature = await asker.signTypedData({ domain: DECRYPTION_DOMAIN, types: REQUEST_TYPES, primaryType: 'UserDecryptRequestVerification', message });
  const body = {
    handleContractPairs: handles.map((handle) => ({ handle, contractAddress: contract })),
    requestValidity: { startTimestamp: String(start), durationDays: '1' },
    contractsChainId: String(HOST_CHAIN),
    contractAddresses: [contract],
    userAddress: asker.address,
    signature: signature.slice(2),
    extraData: '0x00',
    publicKey: publicKey.slice(2),
  };
  return request('v2/user-decrypt', body, handles, options);
}

export const count = (answer: Answer | undefined, verdict: Verdict) => (answer ? Object.values(answer.verdicts).filter((v) => v === verdict).length : 0);
