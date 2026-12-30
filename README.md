# Netroom

**Firms that owe each other settle everything with one small payment each, without showing anyone their books.**

Five firms in a supply chain owe each other eleven invoices, 37,860 dollars in all. Most of it runs in circles. If somebody
could see every invoice, it would turn out that 3,130 dollars settle all of them. Nobody wants to be the one who shows theirs.

In Netroom each firm enters what it owes, encrypted. A contract on BNB Smart Chain (BSC) adds up both sides for every firm without
reading a single amount, collects one net payment, and pays everyone in one transaction. If one firm is short, everybody gets
their money back. It is built on the [Zama Protocol](https://docs.zama.org/protocol) and runs on BSC testnet.

<!-- live:start -->
| | |
|---|---|
| Netroom | [`0xa0f97408e3bf36cd06d5461a7dfde6b964677804`](https://testnet.bscscan.com/address/0xa0f97408e3bf36cd06d5461a7dfde6b964677804) |
| PracticeDesk (test firms) | [`0x4fa7a6d7efdbe9646a7b5324224cb0ea627ce0b5`](https://testnet.bscscan.com/address/0x4fa7a6d7efdbe9646a7b5324224cb0ea627ce0b5) |
| Settles in | Zama's cUSDCMock [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |
| A recorded run | room 1: 38,547 owed, 4,528 paid, [0x74472194…](https://testnet.bscscan.com/tx/0x74472194efad0526196c09b0d23083a5c3329ceee0115751b87676f999c4ef04) |

Every transaction of the recorded run is in [EVIDENCE.md](EVIDENCE.md).
<!-- live:end -->

## For judges: three minutes, no wallet

| | Do this | What you see |
|---|---|---|
| 0:00 | Open [the site](https://netroom.swiftbotlab.workers.dev) and guess: 38,547 dollars are owed, how little settles it? | The debts of a real room on BSC testnet fall together into one small payment each |
| 0:15 | Press **No. Let me read them**, then **Ask for all 20** | Your browser asks Zama's network for every debt in that room. It refuses all of them in about two seconds, and you can read its own words |
| 0:30 | Press **Ask for the totals instead** | The same request, for the values the room published. These open, and Zama's contract checks the signatures |
| 0:45 | Press **Take a seat yourself**, then **Start** | You are the fifth firm. Enter debts, agree, pay in, settle. The site makes a throwaway wallet and pays its test gas |
| 2:30 | Press **Try to read the others' debts** | Now you attack from inside, with a member's key. Your own lines are yours, the others stay shut |

Then, if you have two more minutes: **Now with a firm that can't pay**.

| Judged on | Short answer | Where to check |
|---|---|---|
| Use case | One sum over everybody's debts, which nobody may see. Public data would end it | [Why it needs encryption](#why-it-needs-encryption), [/break-in](https://netroom.swiftbotlab.workers.dev/break-in) |
| Confidentiality design | Each debt opens for the two firms it is between, and for nobody else | [Who can read what](#who-can-read-what), [PRIVACY.md](PRIVACY.md), [`Privacy.t.sol`](contracts/test/Privacy.t.sol), [`Leaks.t.sol`](contracts/test/Leaks.t.sol) |
| Does it hold? | We asked Zama's network for all 2,389 sealed values in the first 53 rooms, twice. It refused every one, both times | [BREAKIN.md](BREAKIN.md), and [`break-in.mjs`](scripts/break-in.mjs) to do it again |
| Works end to end | Three rooms on BSC testnet: settled, refunded, settled again without the firm that was short | [EVIDENCE.md](EVIDENCE.md), every transaction |
| Ease of use | No wallet, no gas, no sign-up. Works on a phone | The site |
| Mainnet readiness | 200 contract tests, no owner, no upgrade path, no fee, every step inside the gas and compute limits | [ARCHITECTURE.md](ARCHITECTURE.md), [`contracts/test`](contracts/test), [Limits](#limits) |

## Try it

Open the app and press **Settle a room yourself**. No wallet is needed: it makes a throwaway one in your browser and pays its test gas. Four
practice firms join you, and you play a whole room in about two minutes. Then press **Now with a firm that can't pay**.

To use it with other people, press **Rooms** and enter their addresses. Anyone can look at a room at `/check/<number>` without
a wallet and see exactly what a stranger sees, and try to open its amounts at `/break-in/<number>`.

## Why it needs encryption

Netting needs one sum over everybody's numbers, and nobody may see the others' numbers. So today it takes a clearing house that
every member trusts with its customers, suppliers and prices. A public blockchain is worse: it shows them to everyone. A private
transfer doesn't help either, because it hides one payment between two firms and cannot add up debts across five.

Here the sum is done on encrypted numbers. Take the encryption away and there is no product left.

## Does anybody need this?

Netting between ordinary firms already works where one party may see everything. In Slovenia a public agency, AJPES, runs it every
month: firms report whom they owe and how much, and the agency cancels out what it can. In 2025 that came to
[57.9 million euros](https://www.ajpes.si/Bonitetne_storitve/Vecstranski_pobot/Porocila), 2.4% of the debts reported. In 2012, in the middle of a credit
crunch, it was [683 million euros for 14,000 companies](https://www.mdpi.com/1911-8074/13/12/295). The largest banks do the same for
currency trades through one company, CLS, which says this
["shrinks funding requirements by over 96%"](https://www.cls-group.com/products/settlement/clssettlement/).

Both depend on somebody in the middle who sees every debt that is netted. Netroom is for groups that have nobody like that. How
much a room saves depends on how much of its debt runs in circles. Our example was made to show a room with many. We don't promise
a number.

We are not the first to work on private netting. [ARCHITECTURE.md](ARCHITECTURE.md#others-who-work-on-this) says who else does and
how Netroom differs.

## Who can read what

| | The two firms it is between | Other members | Anyone else, us included |
|---|---|---|---|
| One debt | yes | no | no |
| A firm's net amount, what it paid in and got out | only that firm | no | no |
| Whether the room settled | yes | yes | only if the room publishes |
| Who was short | after closing, if the reader itself was not | after closing, if the reader itself was not | no |
| Total owed, total paid | only if the room publishes | only if the room publishes | only if the room publishes |
| Who is in the room and when they act | public | public | public |

The issuer of the token can see payments and balances, but no debt.

[PRIVACY.md](PRIVACY.md) has the full table, fourteen things that can still give a firm away, and whom you have to trust. The tests
try to open every value with every key and compare the result with that table.

## How a room runs

1. **Enter.** Each firm enters what it owes every other member, zeros included, encrypted in its own browser.
2. **Agree.** Each firm reads the lines that are about it. Paying in means agreeing to exactly that version of the list.
3. **Pay in.** Everybody makes one payment in cUSDC, a dollar token with encrypted amounts. A firm that is owed money pays in an encrypted zero, so that nobody can tell
   payers from receivers.
4. **Settle.** One transaction pays everyone: the net amounts if all payments were complete, refunds if not. The contract does not
   learn which. If at least three firms are left, they can go on without the one that was short, and nobody has to enter anything
   again.

Paying in and settling need no decryption, so they work even while Zama's relayer is down. Entering debts and reading results need
it. [ARCHITECTURE.md](ARCHITECTURE.md) explains the
contract and the reasons behind it.

## What is in here

| Folder | |
|---|---|
| `contracts/` | `Netroom.sol`, the practice firms, a copy without encryption for comparison, and the Foundry tests |
| `app/` | The web app (React, Vite, Zama's SDK) |
| `worker/` | Serves the app and hands out test BNB, with limits |
| `scripts/` | Deploy, verify, play three rooms on a real chain, rehearse on a copy of one, write the evidence page, try to break in |
| `dev/` | A local chain with working encryption, for development |

## Run it yourself

You need Node 22.23.4 or newer and, for the contract tests, [Foundry](https://getfoundry.sh) 1.5.1. Start each line in the top
folder, and leave the chain running in a terminal of its own.

```bash
# contract tests
cd contracts && npm ci && forge test

# a local chain with everything on it
cd dev && npm ci && npx hardhat node            # leave this running
cd scripts && npm ci && node deploy.mjs local && node roundtrip.mjs local
cd app && npm ci && npm run dev                 # http://localhost:5173
```

[DEPLOY.md](DEPLOY.md) has the steps for BSC testnet.

## Limits

- It hides amounts and who owes whom. It does not hide that these firms are in a room together.
- It settles debts that the members agree on. Each firm sees what the others say they owe it before it pays in. Netroom does not
  prove that an invoice is real and does not decide disputes.
- It moves the money. That the invoices count as paid afterwards is something the members have to agree on in a contract of their
  own, whose hash can go into the room.
- Until everyone has paid in, one member can stop a room. It cannot take or trap anyone's money.
- Three to ten members per room.
- No outside firm has audited the contract. It runs on a test network with test money.

## License

MIT
