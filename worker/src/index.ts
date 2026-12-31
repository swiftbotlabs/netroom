import { isAddress } from 'viem';
import { siteHeaders } from './headers';
import { json, refuse, SAY, type Reply } from './replies';
import { isFromThisSite, networkOf, readShort } from './request';
import type { Env } from './settings';
import type { Cards } from './table';

export { InviteTable } from './table';
export { GasTap } from './tap';

/** An address in JSON takes about 60 bytes, a card for a table about 260. */
const LONGEST_BODY = 512;

// Cloudflare answers for every file that exists, without running this code. What arrives here is the API,
// a page of the app such as /room/1, or an address that does not exist.
export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === '/api/gas') return await gas(request, env);
      if (pathname === '/api/health') return await health(request, env);
      if (pathname === '/api/table') return await newTable(request, env);
      const [, id] = /^\/api\/table\/([0-9a-f]{32})$/.exec(pathname) ?? [];
      if (id) return await table(request, env, id);
      if (pathname.startsWith('/api/')) return json(404, { error: SAY.nothingHere });
      return await page(request, env, pathname);
    } catch (error) {
      console.error('Request failed:', error instanceof Error ? error.message : 'unknown error');
      return json(500, { error: SAY.broken });
    }
  },
} satisfies ExportedHandler<Env>;

const theTap = (env: Env) => env.TAP.get(env.TAP.idFromName('tap'));

async function gas(request: Request, env: Env) {
  if (request.method !== 'POST') return json(405, { error: SAY.onlyPost }, { Allow: 'POST' });
  const { status, body, retryAfter } = await drip(request, env);
  return json(status, body, retryAfter ? { 'Retry-After': String(retryAfter) } : {});
}

async function drip(request: Request, env: Env): Promise<Reply> {
  if (!isFromThisSite(request)) return refuse(403, SAY.otherSite);
  const text = await readShort(request, LONGEST_BODY);
  if (text === undefined) return refuse(413, SAY.tooLarge);
  const address = addressIn(text);
  if (address === undefined) return refuse(400, SAY.badJson);
  if (!isAddress(address) || BigInt(address) === 0n) return refuse(400, SAY.badAddress);
  return theTap(env).drip(address, networkIn(request));
}

function addressIn(text: string): string | undefined {
  try {
    const { address } = JSON.parse(text) as { address?: unknown };
    return typeof address === 'string' ? address : undefined;
  } catch {
    return undefined;
  }
}

const networkIn = (request: Request) => networkOf(request.headers.get('CF-Connecting-IP') ?? 'unknown');
const theTable = (env: Env, id: string) => env.TABLE.get(env.TABLE.idFromName(id));

/** Makes a table for one invite link. Its number is random, so that nobody finds a table without the link. */
async function newTable(request: Request, env: Env) {
  if (request.method !== 'POST') return json(405, { error: SAY.onlyPost }, { Allow: 'POST' });
  if (!isFromThisSite(request)) return json(403, { error: SAY.tableSite });
  if (!(await theTap(env).mayInvite(networkIn(request)))) return json(429, { error: SAY.tableLimit });
  const id = crypto.randomUUID().replaceAll('-', '');
  await theTable(env, id).open();
  return json(200, { id });
}

/** GET: who sits at the table, encrypted. POST: sit down. */
async function table(request: Request, env: Env, id: string) {
  let answer: Cards | 'gone' | 'full';
  if (request.method === 'GET') {
    answer = await theTable(env, id).look();
  } else if (request.method === 'POST') {
    if (!isFromThisSite(request)) return json(403, { error: SAY.tableSite });
    const text = await readShort(request, LONGEST_BODY);
    if (text === undefined) return json(413, { error: SAY.tooLarge });
    const { seat, card } = fields(text);
    if (!/^[0-9a-f]{32}$/.test(seat) || !/^[\w-]{40,300}$/.test(card)) return json(400, { error: SAY.badCard });
    answer = await theTable(env, id).sit(seat, card);
  } else {
    return json(405, { error: SAY.onlyGetPost }, { Allow: 'GET, POST' });
  }
  if (answer === 'gone') return json(404, { error: SAY.tableGone });
  if (answer === 'full') return json(409, { error: SAY.tableFull });
  return json(200, answer);
}

function fields(text: string): { seat: string; card: string } {
  try {
    const { seat, card } = JSON.parse(text) as Record<string, unknown>;
    if (typeof seat === 'string' && typeof card === 'string') return { seat, card };
  } catch {
    // the same as a missing field
  }
  return { seat: '', card: '' };
}

async function health(request: Request, env: Env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, { error: SAY.onlyGet }, { Allow: 'GET, HEAD' });
  return json(200, { ok: true, ...(await theTap(env).status()) });
}

/** Pages exist only inside the app, so all of them get index.html. A missing file is really missing. */
async function page(request: Request, env: Env, pathname: string) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { ...siteHeaders(), Allow: 'GET, HEAD' } });
  }
  if (/\.\w+$/.test(pathname)) {
    return new Response('Not found', { status: 404, headers: { ...siteHeaders(), 'Cache-Control': 'no-store' } });
  }
  return env.ASSETS.fetch(new Request(new URL('/', request.url), request));
}
