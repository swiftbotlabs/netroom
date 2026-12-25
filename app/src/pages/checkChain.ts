// What a stranger needs besides the room itself: a proof check that costs nothing, and the room's history.
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  decodeFunctionData,
  encodeAbiParameters,
  formatLog,
  http,
  numberToHex,
  parseAbi,
  parseAbiParameters,
  parseEventLogs,
  type Hex,
  type PublicClient,
  type RpcLog,
} from 'viem';
import { netroomAbi } from '../chain/abi';
import { chain, deployment, LOCAL, RPC_URLS } from '../chain/config';
import type { Room } from '../chain/netroom';
import { publicClient } from '../chain/wallet';

export type Totals = NonNullable<Room['totals']>;

// ------------------------------------------------------------------------------------------------
// The proof
// ------------------------------------------------------------------------------------------------

const VERIFIER = parseAbi(['function verifyDecryptionEIP712KMSSignatures(bytes32[] handles, bytes result, bytes proof) returns (bool)']);

/**
 * Asks Zama's verifier contract whether its key holders signed exactly these totals for this room. It is the
 * check that `recordTotals` makes, but as a free read, and it also works after the totals were stored.
 */
export async function totalsAreSigned(room: Pick<Room, 'settledOk' | 'gross' | 'net'>, totals: Totals, proof: Hex): Promise<boolean> {
  const { bscTestnet, hardhat } = await import('@zama-fhe/sdk/chains');
  const result = encodeAbiParameters(parseAbiParameters('bool, uint64, uint64'), [totals.settled, totals.gross, totals.net]);
  try {
    const answer = await publicClient.simulateContract({
      address: (LOCAL ? hardhat : bscTestnet).kmsContractAddress,
      abi: VERIFIER,
      functionName: 'verifyDecryptionEIP712KMSSignatures',
      args: [[room.settledOk, room.gross, room.net], result, proof],
    });
    return answer.result;
  } catch (error) {
    // A false total changes the signed message, so the signatures point at unknown signers and the call reverts.
    if (error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionRevertedError)) return false;
    throw error;
  }
}

/** The proof starts with the number of signatures in it. */
export const signaturesIn = (proof: Hex) => Number.parseInt(proof.slice(2, 4) || '0', 16);

// ------------------------------------------------------------------------------------------------
// The history
// ------------------------------------------------------------------------------------------------

// Public nodes answer only for short ranges, and most of them forget old logs.
const SPAN = 900;
const MOST_CALLS = 48;
const AFTER_CLOSING = 2_000;

const eventsOf = (logs: RpcLog[]) => parseEventLogs({ abi: netroomAbi, logs: logs.map((log) => formatLog(log)) });
export type RoomEvent = ReturnType<typeof eventsOf>[number];

export interface RoomStep {
  hash: Hex;
  block: number;
  events: RoomEvent[];
}

export interface History {
  steps: RoomStep[];
  /** False if some block ranges were left out or refused. */
  complete: boolean;
  /** The node that still has this room's logs. */
  client: PublicClient;
}

async function logsBetween(client: PublicClient, room: Room, from: number, to: number) {
  const filter = {
    address: deployment!.netroom,
    topics: [null, numberToHex(room.id, { size: 32 })],
    fromBlock: numberToHex(from),
    toBlock: numberToHex(to),
  };
  return eventsOf((await client.request({ method: 'eth_getLogs', params: [filter] })) as RpcLog[]);
}

/** A node that forgot old logs may answer with an empty list, so ask for one that must be there. */
async function nodeWithHistory(room: Room): Promise<PublicClient | undefined> {
  for (const url of RPC_URLS) {
    const client = createPublicClient({ chain, transport: http(url, { retryCount: 1, timeout: 10_000 }) }) as PublicClient;
    try {
      const events = await logsBetween(client, room, room.openedBlock, room.openedBlock);
      if (events.some((event) => event.eventName === 'RoomOpened')) return client;
    } catch {
      /* the next node may know */
    }
  }
  return undefined;
}

function rangesFor(from: number, to: number): { ranges: [number, number][]; all: boolean } {
  const ranges: [number, number][] = [];
  for (let start = from; start <= to; start += SPAN) ranges.push([start, Math.min(start + SPAN - 1, to)]);
  if (ranges.length <= MOST_CALLS) return { ranges, all: true };
  // A room can stay open for a month. Its two ends say the most.
  return { ranges: [...ranges.slice(0, MOST_CALLS / 2), ...ranges.slice(-MOST_CALLS / 2)], all: false };
}

/** The transactions that changed this room, oldest first. Undefined if no public node remembers them. */
export async function loadHistory(room: Room): Promise<History | undefined> {
  const client = await nodeWithHistory(room);
  if (!client) return undefined;
  const latest = Number(await client.getBlockNumber());
  const { ranges, all } = rangesFor(room.openedBlock, room.closedBlock ? Math.min(room.closedBlock + AFTER_CLOSING, latest) : latest);

  const events: RoomEvent[] = [];
  let complete = all;
  const next = ranges[Symbol.iterator]();
  const worker = async () => {
    for (const [from, to] of next) {
      try {
        events.push(...(await logsBetween(client, room, from, to)));
      } catch {
        complete = false;
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);

  const steps = new Map<Hex, RoomStep>();
  events.sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
  for (const event of events) {
    const step = steps.get(event.transactionHash);
    if (step) step.events.push(event);
    else steps.set(event.transactionHash, { hash: event.transactionHash, block: Number(event.blockNumber), events: [event] });
  }
  return { steps: [...steps.values()], complete, client };
}

/** The proof that was sent along when the totals were stored. It lets anyone check them without Zama's relayer. */
export async function proofOnChain(history: History): Promise<{ totals: Totals; proof: Hex } | undefined> {
  const step = history.steps.find((s) => s.events.some((event) => event.eventName === 'TotalsRecorded'));
  if (!step) return undefined;
  const { input } = await history.client.getTransaction({ hash: step.hash });
  const call = decodeFunctionData({ abi: netroomAbi, data: input });
  if (call.functionName !== 'recordTotals') return undefined;
  const [, settled, gross, net, proof] = call.args;
  return { totals: { settled, gross, net }, proof };
}
