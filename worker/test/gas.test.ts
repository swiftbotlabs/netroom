import { reset, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env as bindings } from 'cloudflare:workers';
import { getAddress, numberToHex, parseEther } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { SAY } from '../src/replies';
import type { Env } from '../src/settings';
import type { TapStatus } from '../src/tap';
import { FakeNode } from './fakeNode';

const env = bindings as unknown as Env;
const SITE = 'https://netroom.test';
const TAP = privateKeyToAddress(`0x${'11'.repeat(32)}`);
const visitor = (n: number) => getAddress(numberToHex(0xabcdef0000n + BigInt(n), { size: 20 }));

let node: FakeNode;
let logged: string[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T10:00:00Z') });
  node = new FakeNode(TAP);
  logged = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...parts) => void logged.push(parts.join(' ')));
  }
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await reset();
});

interface Ask {
  ip?: string;
  body?: string;
  method?: string;
  headers?: Record<string, string>;
}

type Incoming = Parameters<typeof worker.fetch>[0];
const send = (request: Request) => worker.fetch(request as Incoming, env);

async function ask(address: string, { ip = '203.0.113.7', body, method = 'POST', headers }: Ask = {}) {
  const request = new Request(`${SITE}/api/gas`, {
    method,
    headers: { Origin: SITE, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, ...headers },
    body: method === 'POST' ? (body ?? JSON.stringify({ address })) : undefined,
  });
  const response = await send(request);
  const answer = (await response.json()) as { hash?: string; error?: string };
  return { status: response.status, headers: response.headers, ...answer };
}

const health = async () => {
  const response = await send(new Request(`${SITE}/api/health`));
  return { status: response.status, ...((await response.json()) as TapStatus & { ok: boolean }) };
};
const theTap = () => env.TAP.get(env.TAP.idFromName('tap'));
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);

/** Runs `work` with other limits. The Durable Object reads its settings from its own `env`, so change that. */
async function withVars(vars: Partial<Env>, work: () => Promise<void>) {
  const change = (values: Partial<Env>) =>
    runInDurableObject(theTap(), (tap) => {
      const own = (tap as unknown as { env: Env }).env;
      const before = Object.fromEntries(Object.keys(values).map((name) => [name, own[name as keyof Env]]));
      Object.assign(own, values);
      return before as Partial<Env>;
    });
  const before = await change(vars);
  try {
    await work();
  } finally {
    await change(before);
  }
}

describe('a drip', () => {
  it('sends 0.004 test BNB on chain 97 and returns the hash', async () => {
    const answer = await ask(visitor(1));
    expect(answer.status).toBe(200);
    expect([...node.sent.keys()]).toEqual([answer.hash]);
    const [transfer] = node.sent.values();
    expect(transfer).toMatchObject({ from: TAP, value: parseEther('0.004'), nonce: 7, chainId: 97, gas: 21_000n });
    expect(getAddress(transfer!.to!)).toBe(visitor(1));
    expect(answer.headers.get('Cache-Control')).toBe('no-store');
    expect(await health()).toMatchObject({ ok: true, tap: 'ready', dripsToday: 1, dripsPerDay: 300, address: TAP });
  });

  it('gives the same transfer back when it is asked for twice within a minute', async () => {
    const first = await ask(visitor(1));
    const second = await ask(visitor(1));
    expect(second.hash).toBe(first.hash);
    expect(node.sent.size).toBe(1);
  });

  it('leaves out a wallet that has enough', async () => {
    node.visitorBalance = parseEther('0.002');
    expect(await ask(visitor(1))).toMatchObject({ status: 400, error: SAY.hasEnough });
    node.visitorBalance -= 1n;
    expect((await ask(visitor(1))).status).toBe(200);
  });

  it('gives each of many visitors at once their own transaction number', async () => {
    node.mines = false;
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => ask(visitor(i), { ip: `198.51.100.${i}` })));
    expect(answers.map((a) => a.status)).toEqual(Array(12).fill(200));
    expect([...node.sent.values()].map((t) => t.nonce)).toEqual(Array.from({ length: 12 }, (_, i) => 7 + i));
  });

  it('sends people away when the line is too long', async () => {
    const answers = await Promise.all(Array.from({ length: 25 }, (_, i) => ask(visitor(i), { ip: `198.51.100.${i}` })));
    expect(answers.filter((a) => a.status === 200)).toHaveLength(20);
    const busy = answers.filter((a) => a.status === 503);
    expect(busy).toHaveLength(5);
    expect(busy[0]).toMatchObject({ error: SAY.busy });
  });

  it('believes the chain again when an earlier transfer got lost', async () => {
    node.mines = false;
    await ask(visitor(1));
    minutes(2);
    await ask(visitor(2));
    expect([...node.sent.values()].map((t) => t.nonce)).toEqual([7, 7]);
  });

  it('fills the gap of a lost transfer even if somebody asks every few seconds', async () => {
    node.mines = false;
    for (let i = 0; i < 5; ++i) {
      expect((await ask(visitor(i), { ip: `198.51.100.${i}` })).status).toBe(200);
      minutes(0.4);
    }
    // The first one is the only one that the nodes are waiting for. After a minute it is replaced, and the
    // ones behind it keep their numbers.
    expect([...node.sent.values()].map((t) => t.nonce)).toEqual([7, 8, 9, 7, 10]);
  });

  it.each([
    ['1 wei', 1n, 100_000_000n],
    ['0.2 gwei', 200_000_000n, 200_000_000n],
    ['900 gwei', 900_000_000_000n, 5_000_000_000n],
  ])('pays a sensible gas price when the node says %s', async (_, says, pays) => {
    node.gasPrice = says;
    await ask(visitor(1));
    expect([...node.sent.values()][0]!.gasPrice).toBe(pays);
  });
});

describe('limits', () => {
  it('gives one wallet three drips, ever', async () => {
    for (let i = 0; i < 3; ++i) {
      expect((await ask(visitor(1), { ip: `198.51.100.${i}` })).status).toBe(200);
      minutes(60 * 24);
    }
    // Capital letters do not make it another wallet.
    const again = await ask(visitor(1).toLowerCase(), { ip: '198.51.100.9' });
    expect(again).toMatchObject({ status: 429, error: SAY.addressLimit });
    expect(node.sent.size).toBe(3);
  });

  it('gives one network twelve drips a day', async () => {
    for (let i = 0; i < 12; ++i) expect((await ask(visitor(i))).status).toBe(200);
    const thirteenth = await ask(visitor(12));
    expect(thirteenth).toMatchObject({ status: 429, error: SAY.ipLimit });
    expect(thirteenth.headers.get('Retry-After')).toBe(String(14 * 3600));
    expect((await ask(visitor(12), { ip: '203.0.113.8' })).status).toBe(200);
    vi.setSystemTime(new Date('2027-01-06T00:00:01Z'));
    expect((await ask(visitor(13))).status).toBe(200);
    expect(await health()).toMatchObject({ dripsToday: 1 });
  });

  it('treats one IPv6 connection as one network', async () => {
    for (let i = 0; i < 12; ++i) expect((await ask(visitor(i), { ip: `2001:db8:1:2::${i}` })).status).toBe(200);
    expect((await ask(visitor(12), { ip: '2001:db8:1:2:ffff:1:2:3' })).status).toBe(429);
    expect((await ask(visitor(12), { ip: '2001:db8:1:3::1' })).status).toBe(200);
  });

  it('stops for the day at the total', async () => {
    await withVars({ DRIPS_PER_DAY: '2' }, async () => {
      for (let i = 0; i < 2; ++i) expect((await ask(visitor(i), { ip: `198.51.100.${i}` })).status).toBe(200);
      expect(await ask(visitor(3), { ip: '198.51.100.3' })).toMatchObject({ status: 429, error: SAY.dayLimit });
    });
  });

  it('asks the nodes nothing once a limit is reached', async () => {
    for (let i = 0; i < 12; ++i) await ask(visitor(i));
    const before = node.calls;
    await ask(visitor(12));
    expect(node.calls).toBe(before);
  });
});

describe('trouble', () => {
  it('keeps the reserve', async () => {
    node.tapBalance = parseEther('0.014');
    expect(await ask(visitor(1))).toMatchObject({ status: 503, error: SAY.low });
    expect(node.sent.size).toBe(0);
    minutes(1);
    expect(await health()).toMatchObject({ ok: true, tap: 'ready' });
    node.tapBalance = parseEther('0.0139');
    minutes(1);
    expect(await health()).toMatchObject({ ok: true, tap: 'low' });
  });

  it('is off without a key, and says why only on /api/health', async () => {
    await withVars({ GAS_KEY: undefined }, async () => {
      expect(await ask(visitor(1))).toMatchObject({ status: 503, error: SAY.off });
      expect(await health()).toMatchObject({ ok: true, tap: 'off', reason: 'The secret GAS_KEY is not set.' });
    });
  });

  it('refuses to run on a network with real money', async () => {
    await withVars({ CHAIN_ID: '56' }, async () => {
      expect(await ask(visitor(1))).toMatchObject({ status: 503, error: SAY.off });
      expect(node.calls).toBe(0);
    });
  });

  it('never prints the key', async () => {
    const almost = '0x1234567890abcdef';
    await withVars({ GAS_KEY: almost }, async () => {
      expect((await ask(visitor(1))).status).toBe(503);
      expect(JSON.stringify(await health())).not.toContain('1234567890');
    });
    node.trouble = { 'node-a.test': 'silent', 'node-b.test': 'silent' };
    await ask(visitor(1));
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join('\n')).not.toMatch(/1234567890|11111111/);
  });

  it('works with one of the two nodes down', async () => {
    node.trouble = { 'node-a.test': 'silent' };
    expect((await ask(visitor(1))).status).toBe(200);
  });

  it('does not count a drip that no node took', async () => {
    node.trouble = { 'node-a.test': 'refuses', 'node-b.test': 'refuses' };
    const answer = await ask(visitor(1));
    expect(answer).toMatchObject({ status: 503, error: SAY.refused });
    expect(answer.headers.get('Retry-After')).toBe('60');
    expect(await health()).toMatchObject({ dripsToday: 0 });
    node.trouble = {};
    expect((await ask(visitor(1))).status).toBe(200);
  });

  it('gives out a drip when a node answers that its own queue is full', async () => {
    // -32003 is the code for a rejected transaction, and a full txpool uses it: node-b has to be asked.
    node.trouble = { 'node-a.test': 'txpool is full' };
    const answer = await ask(visitor(1));
    expect(answer.status).toBe(200);
    expect(node.sent.has(answer.hash as `0x${string}`)).toBe(true);
    expect(await health()).toMatchObject({ dripsToday: 1 });
  });

  it('counts a drip when only the answer got lost', async () => {
    node.trouble = { 'node-a.test': 'takes it but says nothing', 'node-b.test': 'refuses' };
    const answer = await ask(visitor(1));
    expect(answer.status).toBe(200);
    expect(node.sent.has(answer.hash as `0x${string}`)).toBe(true);
    expect(await health()).toMatchObject({ dripsToday: 1 });
  });

  it('says so when no node answers', async () => {
    node.trouble = { 'node-a.test': 'silent', 'node-b.test': 'silent' };
    expect(await ask(visitor(1))).toMatchObject({ status: 503, error: SAY.noAnswer });
    expect(await health()).toMatchObject({ ok: true, tap: 'off' });
  });
});

describe('what a request may look like', () => {
  it('only POST', async () => {
    const answer = await ask(visitor(1), { method: 'GET' });
    expect(answer).toMatchObject({ status: 405, error: SAY.onlyPost });
    expect(answer.headers.get('Allow')).toBe('POST');
    const post = await send(new Request(`${SITE}/api/health`, { method: 'POST' }));
    expect(post.status).toBe(405);
  });

  it.each([
    ['no JSON', 'address=1'],
    ['no address', '{}'],
    ['null', 'null'],
    ['a number', '{"address": 12}'],
    ['too short', '{"address": "0x1234"}'],
    ['a typing mistake that the capital letters give away', '{"address": "0xF39fd6e51aad88F6F4ce6aB8827279cffFb92266"}'],
    ['the zero address', `{"address": "0x${'0'.repeat(40)}"}`],
  ])('not %s', async (_, body) => {
    const answer = await ask('', { body });
    expect(answer.status).toBe(400);
    expect(node.calls).toBe(0);
  });

  it('not too large, with or without an honest length', async () => {
    expect(await ask('', { body: ' '.repeat(600) })).toMatchObject({ status: 413, error: SAY.tooLarge });
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 10; ++i) controller.enqueue(new TextEncoder().encode(' '.repeat(100)));
        controller.close();
      },
    });
    const request = new Request(`${SITE}/api/gas`, { method: 'POST', headers: { Origin: SITE }, body: stream });
    expect((await send(request)).status).toBe(413);
  });

  it.each([
    ['another site', { Origin: 'https://elsewhere.test', 'Sec-Fetch-Site': 'cross-site' }],
    ['another site in an old browser', { Origin: 'https://elsewhere.test', 'Sec-Fetch-Site': '' }],
    ['a neighbouring subdomain', { 'Sec-Fetch-Site': 'same-site' }],
    ['a sandboxed frame', { Origin: 'null' }],
  ])('not from %s', async (_, headers) => {
    const answer = await ask(visitor(1), { headers });
    expect(answer).toMatchObject({ status: 403, error: SAY.otherSite });
    expect(answer.headers.has('Access-Control-Allow-Origin')).toBe(false);
    expect(node.calls).toBe(0);
  });
});

describe('what is stored about a visitor', () => {
  const stored = () =>
    runInDurableObject(theTap(), async (_, state) => ({
      rows: ['wallets', 'visitors', 'today', 'sent'].map((table) => state.storage.sql.exec(`SELECT * FROM ${table}`).toArray()),
      alarm: await state.storage.getAlarm(),
    }));

  it('is a salted hash, deleted at the end of the day even if nobody comes back', async () => {
    await ask(visitor(1), { ip: '203.0.113.7' });
    const before = await stored();
    expect(JSON.stringify(before.rows)).not.toContain('203.0.113');
    expect(before.rows[1]).toHaveLength(1);
    expect(before.alarm).toBe(Date.parse('2027-01-06T00:00:00Z'));

    vi.setSystemTime(new Date('2027-01-06T00:00:00Z'));
    expect(await runDurableObjectAlarm(theTap())).toBe(true);
    const after = await stored();
    expect(after.rows[1]).toHaveLength(0);
    expect(after.rows[2]![0]!.salt).not.toBe(before.rows[2]![0]!.salt);
    // The wallet's own count has no end date.
    expect(after.rows[0]).toHaveLength(1);
  });
});
