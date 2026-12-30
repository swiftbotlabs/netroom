import { encodeFunctionData, keccak256, parseEventLogs, zeroHash, type Abi, type Address, type Hex, type TransactionReceipt } from 'viem';
import { netroomAbi, practiceDeskAbi, tokenAbi, usdcAbi } from './abi';
import { chain, deployment } from './config';
import { alreadySent } from './nodes';
import { publicClient, type Wallet } from './wallet';

export type Stage = 'open' | 'closed' | 'unwound';

export interface Seat {
  toPay: Hex;
  toReceive: Hex;
  paidIn: Hex;
  /** Whether this member paid in full. Only the member can read it. */
  ok: Hex;
  paidOut: Hex;
  /** Set on closing: one bit per member that paid in full. Reads as 0 for a member that was short itself. */
  whoPaid: Hex;
}

export interface Room {
  id: bigint;
  stage: Stage;
  members: Address[];
  submitted: boolean[];
  funded: boolean[];
  /** Rows copied from the previous room. They cannot be changed. */
  carried: boolean[];
  version: number;
  /** Seconds since 1970. */
  deadline: number;
  publishTotals: boolean;
  /** Present once the published totals have been proven and stored on chain. */
  totals?: { settled: boolean; gross: bigint; net: bigint };
  opener: Address;
  previous?: bigint;
  next?: bigint;
  terms: Hex;
  openedBlock: number;
  closedBlock: number;
  settledOk: Hex;
  gross: Hex;
  net: Hex;
  /** lines[debtor][creditor]: an encrypted amount, or the zero handle if not entered. */
  lines: Hex[][];
  seats: Seat[];
  practice: boolean;
}

const at = () => {
  if (!deployment) throw new Error('Netroom is not deployed on this network yet.');
  return deployment;
};
const netroom = () => ({ address: at().netroom, abi: netroomAbi }) as const;
const desk = () => ({ address: at().practiceDesk, abi: practiceDeskAbi }) as const;
const token = () => ({ address: at().token, abi: tokenAbi }) as const;
const usdc = () => ({ address: at().usdc, abi: usdcAbi }) as const;

const bits = (mask: number, size: number) => Array.from({ length: size }, (_, i) => (mask & (1 << i)) !== 0);
export const isEmpty = (handle: Hex) => handle === zeroHash;

/** Seats that were short, from a member's decrypted `whoPaid`. Undefined if this member may not know. */
export function shortSeats(whoPaid: bigint | undefined, size: number): number[] | undefined {
  if (!whoPaid) return undefined;
  return bits(Number(whoPaid), size).flatMap((paid, i) => (paid ? [] : [i]));
}

// ------------------------------------------------------------------------------------------------
// Reading
// ------------------------------------------------------------------------------------------------

export async function loadRoom(id: bigint): Promise<Room | undefined> {
  const [raw, members, flat, totals, practice] = await Promise.all([
    publicClient.readContract({ ...netroom(), functionName: 'getRoom', args: [id] }),
    publicClient.readContract({ ...netroom(), functionName: 'getMembers', args: [id] }),
    publicClient.readContract({ ...netroom(), functionName: 'getLines', args: [id] }),
    publicClient.readContract({ ...netroom(), functionName: 'getTotals', args: [id] }),
    isPracticeRoom(id),
  ]);
  if (raw.stage === 0) return undefined;
  const size = members.length;
  const seats = await Promise.all(
    members.map((_, i) => publicClient.readContract({ ...netroom(), functionName: 'getSeat', args: [id, BigInt(i)] })),
  );
  return {
    id,
    stage: (['open', 'open', 'closed', 'unwound'] as const)[raw.stage],
    members: [...members],
    submitted: bits(raw.submitted, size),
    funded: bits(raw.funded, size),
    carried: bits(raw.carried, size),
    version: raw.version,
    deadline: Number(raw.deadline),
    publishTotals: raw.publishTotals,
    totals: raw.recorded ? { ...totals } : undefined,
    opener: raw.opener,
    previous: raw.previous || undefined,
    next: raw.next || undefined,
    terms: raw.terms,
    openedBlock: raw.openedBlock,
    closedBlock: raw.closedBlock,
    settledOk: raw.settledOk as Hex,
    gross: raw.gross as Hex,
    net: raw.net as Hex,
    lines: Array.from({ length: size }, (_, d) => flat.slice(d * size, (d + 1) * size) as Hex[]),
    seats: seats as unknown as Seat[],
    practice,
  };
}

/** The settlement's own sealed-totals handles [settledOk, gross, net], read only from a node that already has the
 *  settle block (room.closedBlock >= settleBlock). settle() OVERWRITES gross/net, so a node still behind it returns the
 *  pre-settle handles (right settledOk, stale gross/net), which are not publicly decryptable. Throws CHAIN_LAG until a
 *  caught-up node answers; call it afresh on every decrypt attempt so no loop holds stale handles. */
export async function sealedTotals(id: bigint, settleBlock: bigint): Promise<Hex[]> {
  const r = await publicClient.readContract({ ...netroom(), functionName: 'getRoom', args: [id] });
  if (Number(r.stage) !== 2 || BigInt(r.closedBlock) < settleBlock) {
    throw Object.assign(new Error('the settlement is not on this node yet'), { code: 'CHAIN_LAG' });
  }
  return [r.settledOk as Hex, r.gross as Hex, r.net as Hex];
}

/** Follows re-runs back to the first room, because the desk only knows the rooms it opened itself. */
async function isPracticeRoom(id: bigint): Promise<boolean> {
  let room = id;
  for (let hops = 0; hops < 8 && room !== 0n; ++hops) {
    if (await publicClient.readContract({ ...desk(), functionName: 'isPractice', args: [room] })) return true;
    room = (await publicClient.readContract({ ...netroom(), functionName: 'getRoom', args: [room] })).previous;
  }
  return false;
}

export const roomCount = () => publicClient.readContract({ ...netroom(), functionName: 'roomCount' });

export async function roomsOf(member: Address, max = 20n) {
  return publicClient.readContract({ ...netroom(), functionName: 'getRoomsOf', args: [member, 0n, max] });
}

export const heldFor = (member: Address) =>
  publicClient.readContract({ ...netroom(), functionName: 'heldFor', args: [member] }) as Promise<Hex>;

export const balanceHandle = (owner: Address) =>
  publicClient.readContract({ ...token(), functionName: 'confidentialBalanceOf', args: [owner] }) as Promise<Hex>;

export const usdcBalance = (owner: Address) =>
  publicClient.readContract({ ...usdc(), functionName: 'balanceOf', args: [owner] });

export const gasBalance = (owner: Address) => publicClient.getBalance({ address: owner });

export const mayCollect = (owner: Address) =>
  publicClient.readContract({ ...token(), functionName: 'isOperator', args: [owner, at().netroom] });

let partnerCache: Promise<readonly Address[]> | undefined;
/** The pretend firms of the practice room: Alder, Birch, Cedar, Dune, and the Dune that cannot pay. */
export function practiceFirms() {
  partnerCache ??= publicClient.readContract({ ...desk(), functionName: 'partnerList' });
  partnerCache.catch(() => (partnerCache = undefined));
  return partnerCache;
}

// ------------------------------------------------------------------------------------------------
// Writing
// ------------------------------------------------------------------------------------------------

export class Refused extends Error {
  constructor(
    message: string,
    /** The contract's own error name, when there is one. */
    readonly reason?: string,
  ) {
    super(message);
  }
}

/** BSC refuses transactions above this (EIP-7825). */
const GAS_CAP = 16_777_216n;

/**
 * Others act at the same time, so a call can turn out to be more work than when it was estimated. Unused gas
 * costs nothing. `fund`: whoever pays in last also checks everybody else's payment. `unwind` and `rerun`: every
 * payment that comes in before is one more refund. `start`: every fortieth start also refills the practice firms.
 */
const EXTRA_GAS: Record<string, bigint> = { fund: 1_500_000n, unwind: 1_000_000n, rerun: 1_000_000n, start: 2_500_000n };

function roomy(estimate: bigint, functionName: string) {
  const limit = (estimate * 13n) / 10n + (EXTRA_GAS[functionName] ?? 50_000n);
  return limit < GAS_CAP ? limit : GAS_CAP;
}


/**
 * Signs the call once and hands those exact bytes to the nodes.
 *
 * A guest wallet signs here, so a node with a full txpool can be passed over (wallet.ts `shouldThrow`) and the
 * next node is offered the same signed transaction rather than a new one. If that node answers that it knows the
 * transaction already, it is sent: the hash is the hash of the bytes we signed, whoever took them. An installed
 * wallet keeps signing and sending through its own node, which is the only thing it allows.
 */
async function handOver(
  wallet: Wallet,
  ready: Record<string, unknown>,
  request: { address: Address; abi: Abi | readonly unknown[]; functionName: string; args?: readonly unknown[] },
  gas: bigint,
): Promise<Hex> {
  if (wallet.kind !== 'guest') return wallet.client.writeContract({ ...ready, gas } as never);
  const account = wallet.client.account!;
  const data = encodeFunctionData({ abi: request.abi as Abi, functionName: request.functionName, args: request.args as readonly unknown[] });
  const prepared = await publicClient.prepareTransactionRequest({ account, chain, to: request.address, data, gas } as never);
  const raw = (await wallet.client.signTransaction({ ...(prepared as object), account, chain } as never)) as Hex;
  const hash = keccak256(raw);
  try {
    await publicClient.sendRawTransaction({ serializedTransaction: raw });
  } catch (error) {
    if (!alreadySent(error)) throw error;
  }
  return hash;
}

async function send(wallet: Wallet, request: { address: Address; abi: Abi | readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<TransactionReceipt> {
  // Simulating first turns a revert into a readable reason before anything is signed or paid for.
  const { request: ready } = await publicClient.simulateContract({ account: wallet.client.account!, chain, ...request } as never);
  const estimate = await publicClient.estimateContractGas({ account: wallet.client.account!, ...request } as never);
  const hash = await handOver(wallet, ready as Record<string, unknown>, request, roomy(estimate, request.functionName));
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== 'success') throw new Refused(`The transaction was included but failed: ${hash}`);
  return receipt;
}

export async function openRoom(wallet: Wallet, members: Address[], deadline: number, publishTotals: boolean, terms: Hex) {
  const receipt = await send(wallet, { ...netroom(), functionName: 'open', args: [members, BigInt(deadline), publishTotals, terms] });
  const [event] = parseEventLogs({ abi: netroomAbi, logs: receipt.logs, eventName: 'RoomOpened' });
  return { id: event.args.roomId, hash: receipt.transactionHash };
}

export const submitRow = (wallet: Wallet, id: bigint, handles: Hex[], proof: Hex) =>
  send(wallet, { ...netroom(), functionName: 'submit', args: [id, handles, proof] });

/** Lets Netroom collect this wallet's net payment, for one hour. */
export async function letNetroomCollect(wallet: Wallet) {
  const { timestamp } = await publicClient.getBlock();
  return send(wallet, { ...token(), functionName: 'setOperator', args: [at().netroom, Number(timestamp) + 3600] });
}

export const fund = (wallet: Wallet, id: bigint, version: number) =>
  send(wallet, { ...netroom(), functionName: 'fund', args: [id, version] });

export const settle = (wallet: Wallet, id: bigint) => send(wallet, { ...netroom(), functionName: 'settle', args: [id] });
export const unwind = (wallet: Wallet, id: bigint) => send(wallet, { ...netroom(), functionName: 'unwind', args: [id] });
export const claimHeld = (wallet: Wallet) => send(wallet, { ...netroom(), functionName: 'claimHeld', args: [wallet.address] });

export async function rerun(wallet: Wallet, id: bigint, keep: boolean[], deadline: number) {
  const mask = keep.reduce((sum, kept, i) => (kept ? sum | (1n << BigInt(i)) : sum), 0n);
  const receipt = await send(wallet, { ...netroom(), functionName: 'rerun', args: [id, mask, BigInt(deadline)] });
  const [event] = parseEventLogs({ abi: netroomAbi, logs: receipt.logs, eventName: 'RoomCarriedOver' });
  return { id: event.args.toRoomId, hash: receipt.transactionHash };
}

export const recordTotals = (wallet: Wallet, id: bigint, settled: boolean, gross: bigint, net: bigint, proof: Hex) =>
  send(wallet, { ...netroom(), functionName: 'recordTotals', args: [id, settled, gross, net, proof] });

/** Asks the contract to check a proof without sending anything. Resolves if the signatures are right. */
export const checkTotals = (id: bigint, settled: boolean, gross: bigint, net: bigint, proof: Hex) =>
  publicClient.simulateContract({ ...netroom(), functionName: 'recordTotals', args: [id, settled, gross, net, proof] });

export async function startPractice(wallet: Wallet, shortfall: boolean) {
  const receipt = await send(wallet, { ...desk(), functionName: 'start', args: [shortfall] });
  const [event] = parseEventLogs({ abi: practiceDeskAbi, logs: receipt.logs, eventName: 'PracticeStarted' });
  return { id: event.args.roomId, hash: receipt.transactionHash };
}

export const practiceFirmsPay = (wallet: Wallet, id: bigint) =>
  send(wallet, { ...desk(), functionName: 'partnersFund', args: [id] });

// ------------------------------------------------------------------------------------------------
// Test money
// ------------------------------------------------------------------------------------------------

export const mintUsdc = (wallet: Wallet, amount: bigint) =>
  send(wallet, { ...usdc(), functionName: 'mint', args: [wallet.address, amount] });

export async function wrapUsdc(wallet: Wallet, amount: bigint) {
  const allowed = await publicClient.readContract({ ...usdc(), functionName: 'allowance', args: [wallet.address, at().token] });
  if (allowed < amount) await send(wallet, { ...usdc(), functionName: 'approve', args: [at().token, amount] });
  return send(wallet, { ...token(), functionName: 'wrap', args: [wallet.address, amount] });
}
