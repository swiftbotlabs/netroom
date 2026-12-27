// Which answer from a node is worth asking the next node, and which one ends the attempt.
//
// This file is identical in worker/src/nodes.ts and app/src/chain/nodes.ts, and a test checks that it is. Both
// talk to the same public BSC testnet nodes, and both have to treat them the same way.
//
// Why it exists: viem's fallback transport stops at JSON-RPC code -32003, because that code means "transaction
// rejected". A public BSC testnet node also answers -32003 with "txpool is full" when its own queue is at the
// cap, which says nothing about the transaction: another node takes the very same bytes. On 2026-12-27 that
// stopped every play on the live site at the first write. So a refusal that is about the node goes to the next
// node, and everything that is about the transaction still stops at once.

import { BaseError, ExecutionRevertedError } from 'viem';

/** The node has no room or no time for us. The transaction itself is untouched, so another node may take it. */
const NODE_SIDE =
  /txpool is full|txpool limit|transaction pool is full|mempool is full|too many pending|queue is full|server is busy|server error|rate ?limit|too many requests|service unavailable|temporarily unavailable|try again later|capacity/i;

/** A node telling us it already has this transaction. It is sent, and sending it again changes nothing. */
const ALREADY_SENT = /already known|known transaction|already imported|transaction already exists|duplicate transaction/i;

/** About the transaction, and true wherever it is sent: no other node will answer differently. */
const FINAL =
  /nonce too low|nonce too high|invalid nonce|already used nonce|insufficient funds|insufficient balance|intrinsic gas too low|exceeds block gas|gas limit (is )?(too|exceeds)|oversized data|replacement transaction underpriced|transaction underpriced|invalid sender|invalid signature|does not match the target chain|invalid chain id|chain id mismatch|user rejected|user denied/i;

function text(error: unknown): string {
  // Not `error.message`: viem writes the request into it, and "eth_chainId" or a gas limit in there would read like
  // a verdict on the transaction, so a node that is down would end the attempt.
  if (error instanceof BaseError) return `${error.shortMessage} ${error.details ?? ''}`;
  return error instanceof Error ? error.message : String(error ?? '');
}

export function alreadySent(error: unknown): boolean {
  return ALREADY_SENT.test(text(error));
}

export function nodeRefusal(error: unknown): boolean {
  const t = text(error);
  if (FINAL.test(t) || ExecutionRevertedError.nodeMessage.test(t)) return false;
  return NODE_SIDE.test(t);
}

/**
 * For viem's `fallback({ shouldThrow })`: true ends the attempt, false asks the next node.
 *
 * The transaction is signed once, before the transport is called, so the next node is offered exactly the same
 * bytes; nothing here can cause a second signature or a second transaction.
 */
export function shouldThrow(error: Error): boolean {
  if (alreadySent(error) || nodeRefusal(error)) return false;
  const t = text(error);
  if (FINAL.test(t) || ExecutionRevertedError.nodeMessage.test(t)) return true;
  const code = (error as { code?: unknown }).code;
  // viem's own list, minus the -32003 that a full txpool also uses: 4001 user rejected, 5000 wallet, -32003
  // transaction rejected for a reason of its own.
  return code === 4001 || code === 5000 || code === -32003;
}
