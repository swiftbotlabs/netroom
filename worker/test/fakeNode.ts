import { keccak256, numberToHex, parseEther, parseTransaction, recoverTransactionAddress, type Hex } from 'viem';
import { vi } from 'vitest';

type Trouble = 'silent' | 'refuses' | 'txpool is full' | 'takes it but says nothing';

/** Stands in for the two BSC testnet nodes in vitest.config.ts. */
export class FakeNode {
  tapBalance = parseEther('1');
  visitorBalance = 0n;
  nonce = 7;
  /** False: transfers stay in the queue and the nodes do not count them yet. */
  mines = true;
  gasPrice = 100_000_000n;
  /** Per host name: what is wrong with that node. */
  trouble: Record<string, Trouble> = {};
  readonly sent = new Map<Hex, { from: Hex; to?: string | null; value?: bigint; nonce?: number; chainId?: number; gas?: bigint; gasPrice?: bigint }>();
  calls = 0;

  constructor(readonly tap: string) {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => this.#answer(new Request(input, init)));
  }

  async #answer(request: Request): Promise<Response> {
    ++this.calls;
    const { id, method, params } = (await request.json()) as { id: number; method: string; params: string[] };
    const trouble = this.trouble[new URL(request.url).hostname];
    if (trouble === 'silent') throw new TypeError('connection lost');
    if (method === 'eth_sendRawTransaction') {
      if (trouble === 'refuses') return Response.json({ jsonrpc: '2.0', id, error: { code: -32000, message: 'txpool is full' } });
      // What a public BSC testnet node really answered on 2026-12-27: the code that means "transaction rejected",
      // for a queue of its own that is at the cap.
      if (trouble === 'txpool is full') return Response.json({ jsonrpc: '2.0', id, error: { code: -32003, message: 'txpool is full' } });
      const answer = await this.#take(params[0] as Hex);
      if (trouble) throw new TypeError('connection lost');
      return Response.json({ jsonrpc: '2.0', id, ...answer });
    }
    return Response.json({ jsonrpc: '2.0', id, result: this.#read(method, params) });
  }

  #read(method: string, params: string[]) {
    if (method === 'eth_getBalance') {
      return numberToHex(params[0]!.toLowerCase() === this.tap.toLowerCase() ? this.tapBalance : this.visitorBalance);
    }
    if (method === 'eth_gasPrice') return numberToHex(this.gasPrice);
    if (method === 'eth_getTransactionCount') return numberToHex(this.nonce);
    if (method === 'eth_getTransactionByHash') return this.sent.has(params[0] as Hex) ? { hash: params[0], value: '0x0' } : null;
    throw new Error(`The fake node does not know ${method}`);
  }

  async #take(raw: Hex) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const hash = keccak256(raw);
    if (this.sent.has(hash)) return { error: { code: -32000, message: 'already known' } };
    const { to, value, nonce, chainId, gas, gasPrice } = parseTransaction(raw);
    this.sent.set(hash, { from: await recoverTransactionAddress({ serializedTransaction: raw as never }), to, value, nonce, chainId, gas, gasPrice });
    if (this.mines) ++this.nonce;
    return { result: hash };
  }
}
