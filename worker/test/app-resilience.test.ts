// Tests for the app's relayer resilience (the file lives here because the app has no runner of its own; this is the
// same cross-import the nodes test already uses). Covers: a slow/silent Zama request must not stall a play, and the
// page must keep asking and classify the wait as a relayer delay (not a chain failure).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';
import { explain } from '../../app/src/chain/errors';
import { pollReady, publishTotals, readPublic, TOTALS_PATIENCE, TOTALS_RETRY, TOTALS_TRY_TIMEOUT } from '../../app/src/chain/fhe';

describe('timeouts leave room to retry', () => {
  it('the per-request cap is long enough for Zama, and the patience allows at least two full attempts', () => {
    expect(TOTALS_TRY_TIMEOUT).toBeGreaterThanOrEqual(40_000); // Zama's job can run ~30s+; do not cut it off early
    expect(TOTALS_PATIENCE / (TOTALS_TRY_TIMEOUT + TOTALS_RETRY)).toBeGreaterThanOrEqual(2);
  });
});

describe('explain: a relayer delay is not a chain failure', () => {
  it('relayer / decrypt / readiness / timeout errors are relayer problems', () => {
    expect(explain({ code: 'RELAYER_TIMEOUT', message: 'the relayer did not answer this request in time' }).relayer).toBe(true);
    expect(explain(new Error('readiness check timed out')).relayer).toBe(true);
    expect(explain(new Error('ciphertext not ready for decryption')).relayer).toBe(true);
  });
  it('a full-txpool node error is NOT a relayer problem', () => {
    expect(explain(new Error('txpool is full')).relayer).toBeFalsy();
  });
});

describe('pollReady: one silent request cannot use up the whole patience', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('abandons a request that hangs, after tryTimeout, and asks again', async () => {
    let calls = 0;
    const once = () => { calls++; return calls < 3 ? new Promise<string>(() => {}) : Promise.resolve('totals'); }; // first two hang forever
    const p = pollReady(once, 5 * 60_000, 25_000, 12_000);
    await vi.advanceTimersByTimeAsync(25_000 + 12_000 + 25_000 + 12_000 + 1);
    await expect(p).resolves.toBe('totals');
    expect(calls).toBe(3); // it did not sit on the first hung request for the whole 5 minutes
  });

  it('keeps asking while "not ready" and returns when a later request answers', async () => {
    let calls = 0;
    const once = () => { calls++; return calls < 2 ? Promise.reject(Object.assign(new Error('relayer not ready'), { code: 'RELAYER' })) : Promise.resolve('ok'); };
    const p = pollReady(once, 60_000, 25_000, 12_000);
    await vi.advanceTimersByTimeAsync(12_000 + 1);
    await expect(p).resolves.toBe('ok');
    expect(calls).toBe(2);
  });

  it('gives up after the patience if it never becomes ready', async () => {
    let calls = 0;
    const once = () => { calls++; return Promise.reject(Object.assign(new Error('readiness: not ready'), { code: 'RELAYER' })); };
    const p = pollReady(once, 30_000, 25_000, 12_000).catch((e: unknown) => `threw: ${(e as Error).message}`);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(p).resolves.toMatch(/not ready/);
    expect(calls).toBeGreaterThan(1);
  });

  it('a non-relayer error stops at once, with no retry', async () => {
    let calls = 0;
    const once = () => { calls++; return Promise.reject(new Error('insufficient funds')); };
    const p = pollReady(once, 60_000, 25_000, 12_000).catch(() => 'threw');
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).resolves.toBe('threw');
    expect(calls).toBe(1);
  });
});

describe('readPublic: never ask Zama with empty handles (chain lag)', () => {
  // Reproduces the batch-2 fault: a node a block behind returned the room with its sealed totals still zero; the SDK
  // rejected them client-side (no request) and the page blamed Zama. The guard now stops that before any request.
  it('a zero totals handle throws CHAIN_LAG, never a Zama request', async () => {
    await expect(readPublic(['0x0', '0x0', '0x0'])).rejects.toMatchObject({ code: 'CHAIN_LAG' });
  });
});

describe('explain: the free-gas limit reads plainly, not "That did not work."', () => {
  it('leads with the point and keeps try-tomorrow / own-wallet as the detail', () => {
    const msg = 'Your internet connection has had all the test BNB we give out per day. Please try again tomorrow. You can still use a wallet that holds test BNB.';
    const p = explain(new Error(msg));
    expect(p.title).toMatch(/connection has had all the test BNB/i);
    expect(p.title).not.toMatch(/did not work/i);
    expect(p.detail).toMatch(/tomorrow/i);
    expect(p.detail).toMatch(/wallet that holds test BNB/i);
  });
});

describe('explain: a chain lag is the network catching up, not Zama', () => {
  it('CHAIN_LAG is not a relayer failure and never names Zama', () => {
    const p = explain({ code: 'CHAIN_LAG', message: 'the sealed totals are not on chain yet' });
    expect(p.relayer).toBeFalsy();
    expect(p.title).toMatch(/settlement|network/i);
    expect(p.title).not.toMatch(/Zama/i);
  });
});

// The real bug (both Practice and MemberRoom, same shared publishTotals): settle() OVERWRITES gross/net, so a node
// still behind the settle tx returns the right settledOk with the PRE-settle gross/net. Those are not publicly
// decryptable and fail client-side (DECRYPTION_FAILED) with no HTTP. publishTotals must re-read the handles on every
// attempt (never hold the stale ones) and must never ask Zama with a set that is behind the settle block.
describe('publishTotals: re-reads the settlement handles, never spins on stale ones', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const STALE = ['0x01', '0x02', '0x03'] as Hex[]; // right settledOk, pre-settle gross/net (a node behind the settle block)
  const FRESH = ['0x01', '0x04', '0x05'] as Hex[];
  const CLEAR = { clearValues: { '0x01': true, '0x04': 5n, '0x05': 2n }, decryptionProof: '0xproof' };
  // The pre-settle gross/net are not publicly decryptable, so the relayer SDK fails them client-side — as on the live site.
  const decrypt = (h: Hex[]) =>
    h[1] === FRESH[1] ? Promise.resolve(CLEAR) : Promise.reject(Object.assign(new Error('Public decryption failed'), { code: 'DECRYPTION_FAILED' }));

  it('re-reads every attempt, so a behind node returning stale gross/net cannot stall it (fails if the loop holds handles)', async () => {
    const reads = [STALE, STALE, FRESH, FRESH];
    let i = 0;
    const asked: Hex[][] = [];
    const readSealed = async () => reads[Math.min(i++, reads.length - 1)];
    const p = publishTotals(readSealed, 2 * 60_000, (h) => { asked.push(h); return decrypt(h); });
    await vi.advanceTimersByTimeAsync(3_000 + 3_000 + 1); // two retries, then the fresh read
    await expect(p).resolves.toMatchObject({ values: [true, 5n, 2n] });
    expect(asked.some((h) => h[1] === FRESH[1])).toBe(true); // it re-read to the fresh handles
    expect(asked.filter((h) => h[1] === FRESH[1]).length).toBe(1); // and succeeded on them
  });

  it('a node still behind the settle block (CHAIN_LAG) is retried, and Zama is never asked with stale handles', async () => {
    let i = 0;
    const asked: Hex[][] = [];
    const readSealed = async () => {
      if (i++ < 2) throw Object.assign(new Error('the settlement is not on this node yet'), { code: 'CHAIN_LAG' });
      return FRESH;
    };
    const p = publishTotals(readSealed, 2 * 60_000, (h) => { asked.push(h); return decrypt(h); });
    await vi.advanceTimersByTimeAsync(3_000 + 3_000 + 1);
    await expect(p).resolves.toMatchObject({ values: [true, 5n, 2n] });
    expect(asked.length).toBe(1); // CHAIN_LAG never reached decrypt; only the fresh read did
    expect(asked[0][1]).toBe(FRESH[1]);
  });
});
