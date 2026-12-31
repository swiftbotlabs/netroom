# Netroom's website

One Cloudflare Worker does three things:

- It serves the app (`../app/dist`) with the headers the app needs.
- `POST /api/gas` gives a guest wallet a little test BNB, so that a visitor without a wallet can play. We call this
  the tap.
- `/api/table` keeps the table behind an invite link, where firms gather before a room is opened.

It fits in Cloudflare's free plan. Files are served without running any code of ours. Our code runs only for `/api/*`
and when somebody opens a page such as `/room/1` directly.

## Deploy

You need Node 22.19 or newer, a Cloudflare account, and a finished `scripts/deploy.mjs bscTestnet` (it writes
`deployments/bscTestnet.json`, which the app is built with).

1. Install, once:

   ```sh
   cd app && npm ci
   cd ../worker && npm ci
   npx wrangler login
   ```

2. Build and publish. This also works before the tap has a key: the site runs, and the tap says it is off.

   ```sh
   npm run deploy
   ```

   The last lines show the address, `https://netroom.<your account>.workers.dev`.

3. Make a new wallet for the tap. Use it for nothing else. This writes the key to `tap.key` (git ignores it), and
   prints only the address:

   ```sh
   node --input-type=module -e "
     import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
     import { writeFileSync } from 'node:fs';
     const key = generatePrivateKey();
     writeFileSync('tap.key', key + '\n', { mode: 0o600, flag: 'wx' });
     console.log(privateKeyToAddress(key));"
   ```

4. Send test BNB on BSC testnet to that address. See [How long the tap lasts](#how-long-the-tap-lasts).

5. Hand the key to Cloudflare. It takes effect at once, without another deploy:

   ```sh
   npx wrangler secret put GAS_KEY < tap.key
   ```

   Keep `tap.key` somewhere safe if you want to get the rest of the test BNB back one day, and delete it here.

6. Check:

   ```sh
   SITE=https://netroom.<your account>.workers.dev
   curl -s $SITE/api/health
   curl -sI $SITE/practice | grep -i -E 'cross-origin|content-security'
   curl -s -X POST $SITE/api/gas -H "Origin: $SITE" -H 'Content-Type: application/json' \
     -d '{"address":"<a wallet of yours with no test BNB>"}'
   ```

   Health should say `"tap":"ready"`, and the last call should answer with a transaction hash. Then open the site and play the
   practice run once.

To publish a new version, run `npm run deploy` again. To go back to the one before, run `npx wrangler rollback`. Cloudflare refuses that across a
version that added a new kind of storage, as the invite links did. Then deploy the older code again with the storage kept in `wrangler.jsonc`.
`npx wrangler tail` shows our own error lines as they happen.
To turn the tap off, run `npx wrangler secret delete GAS_KEY`.

## Settings

They are in `wrangler.jsonc` under `vars`. Change one and run `npm run deploy`.

| Name | Default | Meaning |
| --- | --- | --- |
| `CHAIN_ID` | `97` | BSC testnet. The tap refuses to work on any network with real money. |
| `RPC_URLS` | three public nodes | Separated by commas. Questions go to the first one that answers. A transfer is handed to all of them. |
| `DRIP_BNB` | `0.004` | What one drip sends. |
| `ENOUGH_BNB` | `0.002` | A wallet that holds this much gets nothing. Keep it equal to `ENOUGH_GAS` in `app/src/chain/gas.ts`. |
| `RESERVE_BNB` | `0.01` | The tap never goes below this. |
| `DRIPS_PER_ADDRESS` | `3` | For one wallet, ever. |
| `DRIPS_PER_IP_PER_DAY` | `12` | For one internet connection. An office or a school often shares one. |
| `DRIPS_PER_DAY` | `300` | For everybody together. A day starts at 00:00 UTC. |

`GAS_KEY` is a secret and never belongs in this file. Without it the tap is off.

## How long the tap lasts

One room of the practice run costs about 12 million gas on BSC testnet. At the usual 0.1 gwei that is 0.0012 test BNB. The
whole practice run has three rooms and costs about 0.0035, so one drip of 0.004 pays for all of it.

| Test BNB in the tap | Visitors it pays for |
| --- | --- |
| 0.1 | 22 |
| 0.3 | 72 |
| 0.5 | 122 |
| 1 | 247 |

(A chain on your own computer reports about twice as much gas, because Zama's test contracts keep every value in the open there.)

A day can cost at most 300 drips, 1.2 test BNB. When the balance gets too low, the app tells visitors so and asks them
to use a wallet of their own, and health says `"tap":"low"`. Send more to the same address and it goes on by itself.

If gas on BSC testnet gets more expensive, raise `DRIP_BNB`, and raise `ENOUGH_BNB` and `ENOUGH_GAS` with it.

## What the addresses answer

`POST /api/gas` with `{"address": "0x..."}` answers `{"hash": "0x..."}` or `{"error": "a plain sentence"}`.

| Status | When |
| --- | --- |
| 200 | Sent. Asking again within a minute returns the same hash and sends nothing. |
| 400 | Not a wallet address, or the wallet has enough. |
| 403 | The request does not come from a page of this site. |
| 405, 413 | Not a POST request, or too large. |
| 429 | One of the three limits is reached. `Retry-After` says when a daily limit ends. |
| 503 | The tap is off, low or busy, or BSC testnet does not answer. |

`GET /api/health` answers `{"ok": true, "tap": "ready", "dripsToday": 4, "dripsPerDay": 300, "address": "0x..."}`. `tap`
is `ready`, `low` or `off`, and `reason` says why it is off. `address` is the tap's own public address.

`POST /api/table` makes a table and answers `{"id": "<32 hex digits>"}`. At most 30 a day for one internet connection and 2,000 for everybody.
`POST /api/table/<id>` with `{"seat": "<32 hex digits>", "card": "<text>"}` takes a seat, or replaces the card of that seat. `GET /api/table/<id>`
looks. Both answer `{"cards": ["<text>", ...]}` in the order in which the firms sat down, or an error: 404 after a day, 409 when ten seats are taken.
A card is a firm's address and name, encrypted in `app/src/lib/invite.ts` with a key that this Worker never gets.

## What it stores about visitors

- For each wallet that got test BNB: its address, how often, and the last transfer. The chain shows the same.
- For each table: the encrypted cards and a random number for each seat, for one day.
- For each internet connection: a hash of its address with a random salt, and how many drips and invite links it had. Hashes and salt are deleted at
  00:00 UTC, also when nobody visits. Cloudflare keeps the history of this storage for 30 days, so that its owner can go
  back to an earlier state. For that long, the owner of the Cloudflare account could still get the deleted rows back.

Cloudflare itself sees every request, as any host does. Its own log of requests is switched off in `wrangler.jsonc`.

## Headers

`src/headers.ts` decides them. `npm run build` writes them to `_headers` next to the files, and Cloudflare adds them to
every file. The Worker adds the same ones to its own answers. We don't send every request through the Worker, because
then each file would count towards the free plan's daily limit, and the site would stop when that is reached.

- The first two `Cross-Origin` headers let the browser encrypt on several processor cores.
- The Content-Security-Policy names every address the page may call: three BSC testnet nodes, Zama's relayer, the
  storage where Zama keeps the encryption key, and one Sepolia node that Zama's SDK checks that key with.

Encryption stops working if Zama moves the key to another place. The browser console then names the blocked address, and
`curl -s https://relayer.testnet.zama.org/v2/keyurl` shows the new one. Put it into `src/headers.ts` and deploy.

## Run it on your computer

Start the chain in `../dev` (it needs Node 22.23.4 or newer) and deploy to it first (`node ../scripts/deploy.mjs local`).
Then:

```sh
npm run dev          # builds the app for the local chain and serves it on http://127.0.0.1:8787
npm run test:site    # in a second window: opens it in a real browser (needs Playwright with Chromium)
node ../app/e2e/invite.mjs    # there too: three firms meet through a link and settle
npm test             # the rules of the tap and the tables, inside Cloudflare's own runtime, with a made-up chain
```

`wrangler.local.jsonc` is only for this. Its key is one of the public test keys that every Hardhat node prints.

## Limits

- The limits slow down somebody who wants to empty the tap, but a person with many internet connections can still use up
  a day's 300 drips. Keep little in it.
- Test BNB that a guest wallet does not use stays in that wallet.
- There is one tap, and it sends one transfer after the other. If more than 20 people are waiting, the next ones are
  asked to try again in a minute.
