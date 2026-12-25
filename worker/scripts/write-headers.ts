// Writes the `_headers` file that Cloudflare reads next to the static files.
//   node scripts/write-headers.ts ../app/dist
//   node scripts/write-headers.ts .local/dist http://127.0.0.1:8545     (local testing only)
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HASHED_FILES, KEEP_FOREVER, siteHeaders } from '../src/headers.ts';

const [folder, ...extraConnect] = process.argv.slice(2);
if (!folder || !existsSync(join(folder, 'index.html'))) {
  console.error('Usage: node scripts/write-headers.ts <folder with a finished build> [extra address the page may call]');
  process.exit(2);
}

const lines = (headers: Record<string, string>) => Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`);
const file = [
  '/*',
  ...lines(siteHeaders(extraConnect)),
  // Every other file keeps Cloudflare's default, which is to ask for a newer version each time.
  HASHED_FILES,
  ...lines({ 'Cache-Control': KEEP_FOREVER }),
  '',
].join('\n');

const tooLong = file.split('\n').find((line) => line.length > 2_000);
if (tooLong) throw new Error(`Cloudflare ignores header lines over 2000 characters: ${tooLong.slice(0, 60)}...`);
writeFileSync(join(folder, '_headers'), file);
console.log(`Wrote ${resolve(folder, '_headers')}`);
