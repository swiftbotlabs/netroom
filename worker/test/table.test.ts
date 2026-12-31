import { reset, runDurableObjectAlarm } from 'cloudflare:test';
import { env as bindings } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { SAY } from '../src/replies';
import type { Env } from '../src/settings';
import { SEATS } from '../src/table';

const env = bindings as unknown as Env;
const SITE = 'https://netroom.test';
const HOUR = 3_600_000;
const seat = (n: number) => n.toString(16).padStart(32, '0');
const card = (letter: string) => letter.repeat(200);

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T10:00:00Z') }));
afterEach(async () => {
  vi.useRealTimers();
  await reset();
});

type Incoming = Parameters<typeof worker.fetch>[0];
async function call(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
  const request = new Request(`${SITE}/api/table${path}`, {
    method,
    headers: { Origin: SITE, 'Sec-Fetch-Site': 'same-origin', 'CF-Connecting-IP': '203.0.113.7', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const response = await worker.fetch(request as Incoming, env);
  return { status: response.status, ...((await response.json()) as { id?: string; cards?: string[]; error?: string }) };
}
const make = async () => (await call('', 'POST')).id!;

describe('a table', () => {
  it('starts empty and shows the cards in the order in which firms sat down', async () => {
    const id = await make();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(await call(`/${id}`)).toEqual({ status: 200, cards: [] });
    await call(`/${id}`, 'POST', { seat: seat(1), card: card('a') });
    expect((await call(`/${id}`, 'POST', { seat: seat(2), card: card('b') })).cards).toEqual([card('a'), card('b')]);
    expect((await call(`/${id}`)).cards).toEqual([card('a'), card('b')]);
  });

  it('never tells anyone the secret of a seat', async () => {
    const id = await make();
    await call(`/${id}`, 'POST', { seat: seat(77), card: card('a') });
    expect(JSON.stringify(await call(`/${id}`))).not.toContain(seat(77));
  });

  it('replaces the card of a firm that sits down again', async () => {
    const id = await make();
    await call(`/${id}`, 'POST', { seat: seat(1), card: card('a') });
    await call(`/${id}`, 'POST', { seat: seat(2), card: card('b') });
    expect((await call(`/${id}`, 'POST', { seat: seat(1), card: card('c') })).cards).toEqual([card('c'), card('b')]);
  });

  it('has ten seats', async () => {
    const id = await make();
    for (let n = 0; n < SEATS; ++n) expect((await call(`/${id}`, 'POST', { seat: seat(n), card: card('a') })).status).toBe(200);
    expect(await call(`/${id}`, 'POST', { seat: seat(99), card: card('a') })).toEqual({ status: 409, error: SAY.tableFull });
    expect((await call(`/${id}`, 'POST', { seat: seat(0), card: card('z') })).cards![0]).toBe(card('z'));
  });

  it('is gone after a day, and its cards are deleted', async () => {
    const id = await make();
    await call(`/${id}`, 'POST', { seat: seat(1), card: card('a') });
    vi.setSystemTime(Date.now() + 23 * HOUR);
    expect((await call(`/${id}`)).cards).toHaveLength(1);
    vi.setSystemTime(Date.now() + 2 * HOUR);
    expect(await call(`/${id}`)).toEqual({ status: 404, error: SAY.tableGone });
    expect((await call(`/${id}`, 'POST', { seat: seat(2), card: card('b') })).status).toBe(404);
    expect(await runDurableObjectAlarm(env.TABLE.get(env.TABLE.idFromName(id)))).toBe(true);
  });

  it('cannot be made up by asking for a number', async () => {
    expect(await call(`/${seat(5)}`)).toEqual({ status: 404, error: SAY.tableGone });
    expect((await call(`/${seat(5)}`, 'POST', { seat: seat(1), card: card('a') })).status).toBe(404);
    expect((await call('/short')).error).toBe(SAY.nothingHere);
  });
});

describe('what a table refuses', () => {
  it('other sites', async () => {
    const elsewhere = { Origin: 'https://elsewhere.test', 'Sec-Fetch-Site': 'cross-site' };
    expect(await call('', 'POST', undefined, elsewhere)).toEqual({ status: 403, error: SAY.tableSite });
    const id = await make();
    expect((await call(`/${id}`, 'POST', { seat: seat(1), card: card('a') }, elsewhere)).status).toBe(403);
  });

  it('anything that is not a card', async () => {
    const id = await make();
    for (const body of ['no json', 'null', {}, { seat: 'x', card: card('a') }, { seat: seat(1), card: 'short' }, { seat: seat(1), card: '<b>'.repeat(40) }]) {
      expect((await call(`/${id}`, 'POST', body)).status).toBe(400);
    }
    expect((await call(`/${id}`, 'POST', 'x'.repeat(600))).status).toBe(413);
    expect((await call(`/${id}`, 'DELETE')).status).toBe(405);
    expect((await call('')).status).toBe(405);
  });

  it('more than 30 links a day from one connection', async () => {
    for (let n = 0; n < 30; ++n) expect((await call('', 'POST')).status).toBe(200);
    expect(await call('', 'POST')).toEqual({ status: 429, error: SAY.tableLimit });
    expect((await call('', 'POST', undefined, { 'CF-Connecting-IP': '203.0.113.8' })).status).toBe(200);
    vi.setSystemTime(Date.now() + 24 * HOUR);
    expect((await call('', 'POST')).status).toBe(200);
  });
});
