import { BaseError, createPublicClient, custom, fallback, HttpRequestError, RpcRequestError, TransactionRejectedRpcError } from 'viem';
import { bscTestnet } from 'viem/chains';
import { describe, expect, it } from 'vitest';
import { alreadySent, nodeRefusal, shouldThrow } from '../src/nodes';
import * as appCopy from '../../app/src/chain/nodes';

/** The shape viem hands to `shouldThrow`: an RPC error wrapped around the node's own answer. */
function fromNode(code: number, message: string): BaseError {
  const request = new RpcRequestError({ body: {}, error: { code, message }, url: 'https://node-a.test' });
  if (code === TransactionRejectedRpcError.code) return new TransactionRejectedRpcError(request);
  return request;
}

describe('which answers are worth the next node', () => {
  it('passes over a node whose own queue is full, even under the rejected code', () => {
    // The fault of 2026-12-27: -32003 is "transaction rejected", and a full txpool uses it too.
    const error = fromNode(-32003, 'txpool is full');
    expect(nodeRefusal(error)).toBe(true);
    expect(shouldThrow(error)).toBe(false);
    expect(shouldThrow(fromNode(-32000, 'txpool is full: queue is at its cap'))).toBe(false);
    expect(shouldThrow(fromNode(-32005, 'too many requests'))).toBe(false);
    expect(shouldThrow(fromNode(-32603, 'service unavailable'))).toBe(false);
  });

  it('stops at once on anything the transaction itself is refused for', () => {
    for (const [code, message] of [
      [-32003, 'nonce too low'],
      [-32000, 'insufficient funds for gas * price + value'],
      [-32000, 'intrinsic gas too low'],
      [-32000, 'replacement transaction underpriced'],
      [3, 'execution reverted: NotMember'],
      [4001, 'User rejected the request'],
    ] as const) {
      expect(shouldThrow(fromNode(code, message)), message).toBe(true);
    }
  });

  it('counts "already known" as sent, and does not end the attempt', () => {
    for (const message of ['already known', 'known transaction: 0xabc', 'transaction already exists']) {
      expect(alreadySent(fromNode(-32000, message)), message).toBe(true);
      expect(shouldThrow(fromNode(-32000, message)), message).toBe(false);
    }
    expect(alreadySent(fromNode(-32003, 'txpool is full'))).toBe(false);
    expect(alreadySent(new Error('connection lost'))).toBe(false);
  });

  it('hands the same signed transaction to the next node, where viem would have stopped', async () => {
    // The app's own transport, built as wallet.ts builds it. The control is the same stack without shouldThrow.
    const raw = `0x${'ab'.repeat(40)}` as const;
    const seen: string[] = [];
    const full = custom({
      async request({ method, params }) {
        if (method !== 'eth_sendRawTransaction') return '0x1';
        seen.push(`a:${(params as string[])[0]}`);
        throw fromNode(-32003, 'txpool is full');
      },
    });
    const spare = custom({
      async request({ method, params }) {
        if (method !== 'eth_sendRawTransaction') return '0x1';
        seen.push(`b:${(params as string[])[0]}`);
        return `0x${'cd'.repeat(32)}`;
      },
    });
    const send = (transport: ReturnType<typeof fallback>) =>
      createPublicClient({ chain: bscTestnet, transport }).sendRawTransaction({ serializedTransaction: raw });

    await expect(send(fallback([full, spare], { rank: false }))).rejects.toThrow();     // control: viem's default
    seen.length = 0;
    await expect(send(fallback([full, spare], { rank: false, shouldThrow }))).resolves.toMatch(/^0x/);
    expect(seen).toEqual([`a:${raw}`, `b:${raw}`]);                                     // the same bytes, twice
  });

  it('goes on when a node is down, whatever was asked', () => {
    // viem puts the request into the message, and "eth_chainId" there must not read like a wrong chain id.
    for (const method of ['eth_chainId', 'eth_getBalance', 'eth_estimateGas', 'eth_sendRawTransaction']) {
      const down = new HttpRequestError({ url: 'https://node-a.test', body: { method, params: [{ gasLimit: '0x1' }] }, details: 'Failed to fetch' });
      expect(shouldThrow(down), method).toBe(false);
    }
  });

  it('keeps a node-side message that mentions gas or a chain id from reading as a verdict', () => {
    // The words that end an attempt have to be the transaction's own. A node saying "chain id 97" or "gas limit
    // reached" about itself used to match, and a node that is down then stopped the whole play.
    expect(shouldThrow(fromNode(-32000, 'node is busy: gas limit reached for this endpoint'))).toBe(false);
    expect(shouldThrow(fromNode(-32603, 'chain id 97 node temporarily unavailable'))).toBe(false);
    // and the real ones still do
    expect(shouldThrow(fromNode(-32000, 'tx exceeds block gas limit'))).toBe(true);
    expect(shouldThrow(fromNode(-32000, 'invalid chain id for signer'))).toBe(true);
  });

  it('is the same file in the app and in the worker', () => {
    // Both talk to the same nodes; a copy that drifts would make the site and the tap disagree.
    expect(appCopy.shouldThrow.toString()).toBe(shouldThrow.toString());
    expect(appCopy.nodeRefusal.toString()).toBe(nodeRefusal.toString());
    expect(appCopy.alreadySent.toString()).toBe(alreadySent.toString());
  });
});
