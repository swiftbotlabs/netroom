# Putting it on BSC testnet

About 20 minutes once you have the test BNB. You need Node 22.23.4 or newer, a wallet with **0.05 test BNB** for the contracts and
the recorded run, and a Cloudflare account for the website. The [BNB Chain faucet](https://www.bnbchain.org/en/testnet-faucet) gives
0.3 test BNB a day and wants 0.002 real BNB in the wallet.

Each block below starts in the top folder of this repository.

The compiled contracts are in `scripts/artifacts/`, so Foundry is not needed here. `forge build` in `contracts/`, then
`node scripts/export-artifacts.mjs`, makes the same files again from the source.

## 1. Contracts

Put the private key (`0x…`, one line) in a file outside this folder. The scripts read it from there and never print it.

```bash
cd scripts && npm ci
export NETROOM_KEY_FILE=/path/outside/the/repo/deployer.key
node deploy.mjs bscTestnet       # Netroom, PracticeDesk, first refill: about 12 million gas
node deploy-open-book.mjs bscTestnet  # the copy without encryption that /break-in compares with: about 0.45 million gas
node verify.mjs bscTestnet       # publishes the source on Sourcify; also on BscScan if ETHERSCAN_API_KEY is set
```

This writes `deployments/bscTestnet.json`, which the app reads when it is built. Commit it. Netroom settles in Zama's official
`cUSDCMock`; the script stops if that address answers with anything unexpected.

There is nothing to configure or hand over afterwards: neither contract has an owner. The practice firms mint their own test money
when it runs low.

## 2. A recorded run

```bash
cd scripts
node roundtrip.mjs bscTestnet    # plays three rooms, checks the results, writes deployments/roundtrip.bscTestnet.json
node evidence.mjs                # writes EVIDENCE.md and the block "live" in README.md from that file
```

`roundtrip.mjs` plays a room in which everyone pays, one in which a firm cannot pay, and the same debts again without that firm. It
uses a fresh wallet as the visitor and compares what the contract worked out for it with the same sum done in the clear. It ends
with `All checks passed`.

It first makes all transactions and then reads the results. If reading fails, that is Zama's network, and nothing is lost: run
`node roundtrip.mjs bscTestnet read` when it works again. Until then the results wait in `deployments/roundtrip.bscTestnet.unread.json`. [status.zama.org](https://status.zama.org) does not cover BSC testnet, so a green page there says nothing.

## 3. Website

The website is one Cloudflare Worker: it serves the files, hands out test BNB to guest wallets and keeps the tables behind invite links.

```bash
cd app && npm ci
cd ../worker && npm ci
npx wrangler login
npm run deploy                   # builds the app and puts both online
npx wrangler secret put GAS_KEY  # private key of a second wallet that holds only test BNB
```

Use a wallet for `GAS_KEY` that holds nothing else, and send it 0.2 to 0.5 test BNB. Each new guest gets 0.004, which pays for the
whole practice run, three rooms. The limits are in `worker/wrangler.jsonc`. When the wallet is empty, the app says so, and visitors with a
wallet of their own can go on. `worker/README.md` has the details.

## 4. Check it like a visitor

1. Open the site in a private window and press **Try it**. Play it to the end, then **Now with a firm that can't pay**, then
   **Settle without Dune Retail**. The first encryption takes about 20 seconds.
2. Open `/check/<number>` for the room you played. The totals have to match, and the page has to say that the proof is valid.
3. Do both on a phone.

```bash
cd app && APP_URL=https://<your-site> node e2e/practice.mjs   # the same in a scripted browser; needs Playwright
cd app && APP_URL=https://<your-site> node e2e/invite.mjs     # three firms meet through an invite link, then two and a practice firm
```

## Rehearsing without test BNB

`rehearse.mjs` runs everything up to the settlement on a private copy of the real chain, with Zama's real contracts and real proofs
from Zama's relayer. Decryption can't work there, because Zama never sees the copy.

```bash
anvil --fork-url https://bsc-testnet-rpc.publicnode.com --port 8546    # in a terminal of its own
cd scripts && node deploy.mjs fork && node rehearse.mjs practice && node rehearse.mjs big
```
