// Opens the site as the Worker serves it, in a real browser: headers, isolation, deep links, and one drip.
// Needs the chain in ../dev with a deployment, `npm run dev` in this folder, and Playwright with Chromium.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const base = process.env.APP_URL ?? 'http://127.0.0.1:8787';
const chain = 'http://127.0.0.1:8545';
const browser = await chromium.launch();
const page = await browser.newPage();
const blocked = [];
page.on('console', (m) => /content security policy|permissions-policy|cross-origin/i.test(m.text()) && blocked.push(`${page.url()}: ${m.text()}`));
page.on('pageerror', (e) => blocked.push(`${page.url()}: ${e.message}`));

let failed = false;
function check(ok, text) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) failed = true;
}

const files = [];
page.on('response', (response) => response.url().startsWith(`${base}/assets/`) && files.push(response));

for (const path of ['/', '/practice', '/room/1', '/check/1', '/rooms', '/privacy']) {
  const response = await page.goto(base + path, { waitUntil: 'networkidle' });
  const isolated = await page.evaluate(() => crossOriginIsolated);
  const shown = await page.getByRole('banner').isVisible();
  check(response.status() === 200 && isolated && shown, `${path} loads and is cross-origin isolated`);
}
const headers = await Promise.all(files.map((file) => file.allHeaders()));
check(headers.length > 0 && headers.every((h) => h['cross-origin-embedder-policy'] === 'require-corp' && h['content-security-policy'] && /immutable/.test(h['cache-control'])),
  `${headers.length} files under /assets/ came with the headers`);

const missing = await page.request.get(`${base}/assets/not-there.js`);
check(missing.status() === 404 && !/immutable/.test(missing.headers()['cache-control']), 'a missing file is a 404 that nobody keeps');

const address = `0x${[...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
const ask = (where) =>
  where.evaluate(
    async ([url, body]) => {
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).catch(() => undefined);
      return response ? { status: response.status, ...(await response.json()) } : { status: 0 };
    },
    [`${base}/api/gas`, JSON.stringify({ address })],
  );
const drip = await ask(page);
check(drip.status === 200 && /^0x[0-9a-f]{64}$/.test(drip.hash), `the tap answered: ${JSON.stringify(drip)}`);
await page.waitForTimeout(1_500);
const balance = await fetch(chain, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'] }),
}).then((r) => r.json());
check(BigInt(balance.result) === 4_000_000_000_000_000n, 'the new wallet holds 0.004 test BNB');

const elsewhere = await browser.newPage();
await elsewhere.route('http://elsewhere.test/', (route) => route.fulfill({ contentType: 'text/html', body: 'another site' }));
await elsewhere.goto('http://elsewhere.test/');
check((await ask(elsewhere)).status === 0, 'a page of another site cannot use the tap');

const health = await page.request.get(`${base}/api/health`).then((r) => r.json());
check(health.ok && health.tap === 'ready' && health.dripsToday > 0, `health: ${JSON.stringify(health)}`);
check(blocked.length === 0, `nothing was blocked or broke${blocked.length ? `:\n${blocked.join('\n')}` : ''}`);
await browser.close();
process.exit(failed ? 1 : 0);
