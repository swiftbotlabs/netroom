import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// The tests run inside Cloudflare's own runtime, with the real Durable Object. Only the chain is made up.
export default defineConfig({
  // The first request compiles the Worker, which takes a while on a small machine.
  test: { testTimeout: 20_000 },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: { GAS_KEY: `0x${'11'.repeat(32)}`, RPC_URLS: 'https://node-a.test,https://node-b.test' },
      },
    }),
  ],
});
