# Breaking in

Written by `scripts/break-in.mjs` on 2026-12-30 14:24 UTC, at block 151508522. It takes every encrypted value that Netroom
[`0xa0f97408e3bf36cd06d5461a7dfde6b964677804`](https://testnet.bscscan.com/address/0xa0f97408e3bf36cd06d5461a7dfde6b964677804) holds, in rooms 1 to 53, and asks Zama's
network (https://relayer.testnet.zama.org) to open it. The requests are plain HTTPS. The SDK is left out, because it checks the access list itself and
would stop before the network is asked.

| What was tried | What came of it |
|---|---|
| 2,389 sealed values, 956 of them debts, asked for as anybody | 2,389 refused |
| The same 2,389, asked for with the signature of a stranger's key | 2,389 refused |
| Control: 150 values that rooms did publish, with the same request | 150 opened, and Zama's verifier contract accepts the signatures |
| The same kind of debts in an ordinary contract, [`0x19967c6c68504b5aa1e39d82b5929c00928a67e7`](https://testnet.bscscan.com/address/0x19967c6c68504b5aa1e39d82b5929c00928a67e7) | 11 of 11 invoices read from its storage, 37,860 dollars in all |

Read without permission: **0**. Without a clear answer: 0. The network's words for every refusal: `not_allowed_on_host_acl`.

## What this shows, and what it doesn't

- A refusal means that the contract gave the asker no access and that Zama's network kept to that. It is no proof that its key
  holders could not open a value together. [PRIVACY.md](PRIVACY.md) says whom you have to trust.
- The network also refuses values that don't exist. That is why there is a control, and why the script takes the values from
  the contract.
- Almost all rooms were opened by us while testing, with practice firms. What those firms owe is in their source code to
  within 1,023 dollars.
- A member's own key is not used here. The website does that at `/break-in/<room>`, and `contracts/test/Privacy.t.sol` tries every
  value with every member's key.

## Do it again

```bash
cd scripts && npm ci && node break-in.mjs bscTestnet          # all rooms
node break-in.mjs bscTestnet 1 3                              # rooms 1 to 3
```
