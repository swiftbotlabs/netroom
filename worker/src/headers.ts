// The one place that decides which headers the site sends. scripts/write-headers.ts turns them into the
// `_headers` file for the static files, and the Worker adds them to the answers it writes itself.

/** Everything the page may talk to. A script that should not be there has nowhere else to send anything. */
export const CONNECT = [
  // BSC testnet nodes. The same list as RPC_URLS in ../../app/src/chain/config.ts; a test compares them.
  'https://bsc-testnet-rpc.publicnode.com',
  'https://bsc-testnet.bnbchain.org',
  'https://97.rpc.thirdweb.com',
  // Zama's relayer: turns encrypted input into a proof and reads values for people who may see them.
  'https://relayer.testnet.zama.org',
  // Where the relayer's /v2/keyurl answer sends the browser for the encryption key and its parameters.
  'https://zama-mpc-testnet-public-efd88e2b.s3.eu-west-1.amazonaws.com',
  // Zama's SDK checks that key against Zama's contract on Sepolia, through the node in its own preset.
  'https://ethereum-sepolia-rpc.publicnode.com',
];

function contentSecurityPolicy(extraConnect: string[]) {
  const rules: Record<string, string[]> = {
    'default-src': ["'none'"],
    // The encryption code is WebAssembly. This allows compiling that and nothing else.
    'script-src': ["'self'", "'wasm-unsafe-eval'"],
    // The encryption worker is our own file. It starts its threads from blob: addresses.
    'worker-src': ["'self'", 'blob:'],
    // data: because the SDK unpacks its built-in WebAssembly with fetch('data:...'). It sends nothing.
    'connect-src': ["'self'", 'data:', ...CONNECT, ...extraConnect],
    'style-src': ["'self'"],
    'font-src': ["'self'"],
    // Installed wallets hand over their icon as a data: image.
    'img-src': ["'self'", 'data:'],
    'manifest-src': ["'self'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(rules)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ');
}

/** `extraConnect` is for local testing, where the app talks to a chain on this computer. */
export function siteHeaders(extraConnect: string[] = []): Record<string, string> {
  return {
    // The first two let the browser use several threads, which makes encryption much faster. The encryption
    // worker's own file needs them as well, so they go on every file and not only on the page.
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': contentSecurityPolicy(extraConnect),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    // Links to other sites carry no trace of this one. Not 'no-referrer': that may also hide the Origin of a
    // request to our own site, which src/request.ts checks.
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Strict-Transport-Security': 'max-age=31536000',
  };
}

/** Files under /assets/ have a hash of their content in their name, so a copy never goes out of date. */
export const HASHED_FILES = '/assets/*';
export const KEEP_FOREVER = 'public, max-age=31536000, immutable';
