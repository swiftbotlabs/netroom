import { describe, expect, it } from 'vitest';
import { CONNECT, siteHeaders } from '../src/headers';
import { SAY } from '../src/replies';
import { networkOf } from '../src/request';
import appConfig from '../../app/src/chain/config.ts?raw';
import wranglerConfig from '../wrangler.jsonc?raw';
import localConfig from '../wrangler.local.jsonc?raw';

const sources = (name: string) =>
  siteHeaders()['Content-Security-Policy']!.split('; ').find((rule) => rule.startsWith(`${name} `))!.split(' ').slice(1);

describe('content security policy', () => {
  it('lets the app reach each node it is configured to use', () => {
    const [list] = /export const RPC_URLS[^;]*;/.exec(appConfig)!;
    const nodes = [...list.matchAll(/'(https:[^']+)'/g)].map(([, url]) => new URL(url!).origin);
    expect(nodes.length).toBeGreaterThan(0);
    for (const node of nodes) expect(sources('connect-src')).toContain(node);
  });

  it('names whole origins over https and nothing broader', () => {
    for (const url of CONNECT) expect(new URL(url).origin).toBe(url);
    expect(sources('connect-src').filter((source) => source.includes('*') || source.startsWith('http:'))).toEqual([]);
    expect(sources('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'"]);
  });

  it('allows the local chain only when asked to', () => {
    expect(siteHeaders()['Content-Security-Policy']).not.toContain('127.0.0.1');
    expect(siteHeaders(['http://127.0.0.1:8545'])['Content-Security-Policy']).toContain('http://127.0.0.1:8545');
  });
});

it('the sentences fit in the app and are not taken for a problem with the relayer', () => {
  for (const text of Object.values(SAY)) {
    expect(text.length).toBeLessThanOrEqual(200);
    // The words that explain() in ../../app/src/chain/errors.ts looks for.
    expect(text).not.toMatch(/relayer|readiness|timed? ?out|gateway|ciphertext/i);
  }
});

it('both configurations describe the same Worker', () => {
  const parse = (text: string) => JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')) as Record<string, never>;
  const [real, local] = [parse(wranglerConfig), parse(localConfig)];
  for (const part of ['main', 'compatibility_date', 'durable_objects', 'migrations']) expect(local[part]).toEqual(real[part]);
  expect(Object.keys(real.vars)).not.toContain('GAS_KEY');
});

it.each([
  ['203.0.113.7', '203.0.113.7'],
  ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
  ['2001:0db8:0001:0002::9', '2001:db8:1:2'],
  ['2001:db8::1', '2001:db8:0:0'],
  ['::1', '0:0:0:0'],
  ['unknown', 'unknown'],
])('counts %s as %s', (ip, network) => {
  expect(networkOf(ip)).toBe(network);
});
