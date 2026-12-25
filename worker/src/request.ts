// Small checks on incoming requests.

/** True only for a request that a page of this very site has made. Browsers set both headers themselves. */
export function isFromThisSite(request: Request) {
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin') return false;
  return request.headers.get('Origin') === new URL(request.url).origin;
}

/** The body as text, or undefined as soon as it turns out to be longer than `limit` bytes. */
export async function readShort(request: Request, limit: number): Promise<string | undefined> {
  if (Number(request.headers.get('Content-Length') ?? 0) > limit) return undefined;
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of request.body ?? []) {
    length += chunk.byteLength;
    if (length > limit) return undefined;
    chunks.push(chunk);
  }
  return new Blob(chunks).text();
}

/**
 * What counts as one visitor. An IPv6 connection comes with 2^64 addresses, so only its first half, which
 * names the connection, is used.
 */
export function networkOf(ip: string) {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(zeros).fill('0'), ...right].slice(0, 4).map((part) => parseInt(part, 16).toString(16)).join(':');
}
