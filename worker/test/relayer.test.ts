// Tests for "Try to read their books": what the page may and may not conclude from an answer of Zama's network.
// The replies are the real ones of 2026-12-30, shortened to a few values. The file lives here because the app has no
// runner of its own.
import { describe, expect, it } from 'vitest';
import { recoverTypedDataAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { askInPublic, askWithKey, count, DECRYPTION_DOMAIN, judge, RELAYER } from '../../app/src/chain/relayer';
import { SHOWCASE } from '../../app/src/lib/showcase';
import recorded from '../../deployments/roundtrip.bscTestnet.json';

const A: Hex = '0x3cab260a20ffac6faddc5db76a39834bcc7f30c8bfff00000000000000610500';
const B: Hex = '0x13184386a3c9eb063f38b3c0427b134f06b314a520ff00000000000000610500';
const OWN: Hex = '0x536ed7f868cf08807061ccfcb4dd6677ba19f37f02ff00000000000000610500';
const refusal = (...handles: Hex[]) => ({
  status: 'failed',
  error: {
    label: 'not_allowed_on_host_acl',
    message: `Not allowed on host ACL: ACL check failed for ${handles.length} handle(s): ${handles.map((h) => `handle=${h} check=isAllowedForDecryption`).join(', ')}`,
  },
});
const word = (value: bigint) => value.toString(16).padStart(64, '0');

/** A network that queues the request and gives `last` when it is asked again. */
function network(last: { status: number; body: unknown }, waits = 1) {
  const calls: { url: string; body?: Record<string, unknown> }[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined });
    if (init?.method === 'POST' || calls.length <= waits) return Response.json({ status: 'queued', result: { jobId: 'job 1' } }, { status: 202 });
    return Response.json(last.body, { status: last.status });
  }) as typeof fetch;
  return { fake, calls };
}

describe('what counts as a refusal', () => {
  it('is only a value that the network names', () => {
    expect(judge([A, B], 400, refusal(A, B)).verdicts).toEqual({ [A]: 'refused', [B]: 'refused' });
  });
  it('tells apart the values that the asker may read', () => {
    expect(judge([A, OWN, B], 400, refusal(A, B)).verdicts).toEqual({ [A]: 'refused', [OWN]: 'allowed', [B]: 'refused' });
  });
  it('does not depend on upper and lower case', () => {
    expect(judge([A], 400, refusal(A.toUpperCase().replace('0X', '0x') as Hex)).verdicts[A]).toBe('refused');
  });
  it.each([
    ['another error', 400, { status: 'failed', error: { label: 'validation_failed', message: `handle=${A}` } }],
    ['a refusal about other values', 400, refusal(B)],
    ['a refusal without names', 400, { status: 'failed', error: { label: 'not_allowed_on_host_acl', message: 'no' } }],
    ['a server error', 503, { status: 'failed', error: { label: 'readiness_check_timed_out', message: 'try later' } }],
    ['an empty answer', 200, {}],
  ])('is not %s', (_, status, reply) => {
    expect(judge([A], status, reply).verdicts[A]).toBe('unclear');
  });
});

describe('opened values', () => {
  const reply = { status: 'succeeded', result: { decryptedValue: word(1n) + word(38_547_000_000n), signatures: ['ab'.repeat(65), 'cd'.repeat(65)], extraData: '0x00' } };
  it('come back as numbers, with the proof that the verifier contract takes', () => {
    const answer = judge([A, B], 200, reply);
    expect(answer.values).toEqual({ [A]: 1n, [B]: 38_547_000_000n });
    expect(answer.verdicts).toEqual({ [A]: 'opened', [B]: 'opened' });
    expect(answer.proof).toBe(`0x02${'ab'.repeat(65)}${'cd'.repeat(65)}00`);
  });
  it('are not guessed at when the answer has the wrong length', () => {
    expect(judge([A], 200, reply).verdicts[A]).toBe('unclear');
  });
});

describe('asking', () => {
  it('asks for all values in one request and waits for the answer', async () => {
    const { fake, calls } = network({ status: 400, body: refusal(A, B) }, 3);
    const answer = await askInPublic([A, B], { fetch: fake, every: 1 });
    expect(calls[0]).toEqual({ url: `${RELAYER}/v2/public-decrypt`, body: { ciphertextHandles: [A, B], extraData: '0x00' } });
    expect(calls).toHaveLength(4);
    expect(calls[1].url).toBe(`${RELAYER}/v2/public-decrypt/job%201`);
    expect(count(answer, 'refused')).toBe(2);
  });
  it('proves nothing when the network is down', async () => {
    const down = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const answer = await askInPublic([A], { fetch: down });
    expect(answer.verdicts[A]).toBe('unclear');
    expect(answer.said).toContain('could not be reached');
  });
  it('proves nothing when the network never answers', async () => {
    const { fake } = network({ status: 400, body: refusal(A) }, 1e9);
    expect((await askInPublic([A], { fetch: fake, every: 5, patience: 40 })).verdicts[A]).toBe('unclear');
  });
  it('does not ask for something that is not a handle', async () => {
    const { fake, calls } = network({ status: 400, body: refusal(A) });
    expect((await askInPublic(['0x12'], { fetch: fake })).verdicts['0x12']).toBe('unclear');
    expect(calls).toHaveLength(0);
  });
  it('signs a request in the name of the asker', async () => {
    const { fake, calls } = network({ status: 400, body: refusal(A) });
    const key = privateKeyToAccount(generatePrivateKey());
    const contract = recorded.netroom as Hex; // in small letters, as the app has it
    const answer = await askWithKey(key, contract, [A], { fetch: fake, every: 1 });
    expect(answer.verdicts[A]).toBe('refused');
    const body = calls[0].body as { publicKey: string; signature: string; userAddress: string; requestValidity: { startTimestamp: string } };
    expect(calls[0].url).toBe(`${RELAYER}/v2/user-decrypt`);
    expect(body.userAddress).toBe(key.address);
    const signer = await recoverTypedDataAddress({
      domain: DECRYPTION_DOMAIN,
      types: {
        UserDecryptRequestVerification: [
          { name: 'publicKey', type: 'bytes' },
          { name: 'contractAddresses', type: 'address[]' },
          { name: 'startTimestamp', type: 'uint256' },
          { name: 'durationDays', type: 'uint256' },
          { name: 'extraData', type: 'bytes' },
        ],
      },
      primaryType: 'UserDecryptRequestVerification',
      message: { publicKey: `0x${body.publicKey}`, contractAddresses: [contract], startTimestamp: BigInt(body.requestValidity.startTimestamp), durationDays: 1n, extraData: '0x00' },
      signature: `0x${body.signature}`,
    });
    expect(signer).toBe(key.address);
  });
});

describe('the start page', () => {
  it('plays with the numbers of the recorded run', () => {
    const [room] = recorded.rooms;
    expect(room.roomId).toBe(String(SHOWCASE.id));
    expect(room.totals).toEqual({ settled: true, gross: String(SHOWCASE.gross), net: String(SHOWCASE.net) });
  });
  it("sends signed requests where Zama's own preset for BSC testnet says", async () => {
    const { bscTestnet } = await import('../../app/node_modules/@zama-fhe/sdk/dist/esm/chains/index.js');
    expect(bscTestnet.relayerUrl).toBe(RELAYER);
    expect(bscTestnet.gatewayChainId).toBe(DECRYPTION_DOMAIN.chainId);
    expect(bscTestnet.verifyingContractAddressDecryption).toBe(DECRYPTION_DOMAIN.verifyingContract);
  });
});
