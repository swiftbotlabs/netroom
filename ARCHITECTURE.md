# How it works

```
 browser                                BNB Smart Chain testnet                        Zama
 ───────                                ───────────────────────                        ────
 encrypts a row of debts ── submit ──▶  Netroom ── add, max, sub, select ──▶ FHEVM ──▶ coprocessors compute
 reads own lines   ◀──────────────────────────────────────────── user decryption ◀──── key network
 agrees, pays in  ───────── fund ────▶  Netroom ── confidentialTransferFrom ▶ cUSDC
 closes the room  ──────── settle ───▶  Netroom ── one transfer per member ─▶ cUSDC
 anyone: checks the totals ◀─────────── recordTotals (signatures checked) ◀─────────── public decryption
```

## Contracts

| File | What it is |
|---|---|
| `contracts/src/Netroom.sol` | The product. Rooms, encrypted debts, netting, settlement, refunds, running again. No owner, no upgrade, no fee. |
| `contracts/src/practice/PracticeDesk.sol` | Testnet only. Four pretend firms, so that one visitor can see a whole room through. No special rights in Netroom. |
| `contracts/src/practice/OpenBook.sol` | For comparison only: the example's debts in an ordinary contract, so that `/break-in` can show what a bot reads there. Netroom does not use it. |

Netroom settles in any ERC-7984 token chosen at deployment. On BSC testnet that is Zama's official
[cUSDCMock](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78), wrapped from USDCMock one to one.

## The life of a room

1. **`open(members, deadline, publishTotals, terms)`**. Three to ten members, at most 30 days. Anyone can open a room for any
   group; being listed commits nobody to anything. Whether the totals are published is fixed here.
2. **`submit(roomId, row, proof)`**. Each member enters what it owes every other member, zeros included, as one encrypted row
   with one proof. The contract cuts each entry to 2^56 units, so that no sum can overflow, and lets the debtor and the
   creditor read it. A row can be replaced until the first member pays in, unless it was carried over from another room; each
   change raises the room's `version`.
3. **`fund(roomId, version)`**. The member agrees to exactly the version it has checked; if a row changed meanwhile, the call
   reverts. The contract adds up both sides of the member's book and collects the difference:

   ```
   owes      = sum of its row                 toPay     = max(owes, owed) - owed
   owed      = sum of its column              toReceive = max(owes, owed) - owes
   paidIn    = what actually arrived          ok        = paidIn == toPay
   ```

   Everybody makes this call. Whoever is due money pays in an encrypted zero.
4. **`settle(roomId)`**. Once all have paid in, one transaction pays everyone `select(all ok, toReceive, paidIn)`: the net
   amount if every payment was complete, its own money back if one was short. The contract does not know which of the two
   happened. It needs no decryption, so paying in and settling work while Zama's relayer is down. Entering debts
   and reading results need the relayer.
5. **`unwind(roomId)`** if somebody never pays in: any member can call it until the last one has paid in, and anyone after the
   deadline. Everybody who paid in gets the money back. Once all have paid in, the room is there to be settled. Should nobody be
   able to settle it, for example because Zama lowered the compute limit of a transaction, it can be called off from 30 days
   after the deadline, and each refund waits in `claimHeld`.
6. **`rerun(roomId, keep, deadline)`** starts again without the members that held the room up. Any member who stays can call it.
   The debts between those who stay are copied as they are, still encrypted, and cannot be changed. If the old room did settle
   after all, the copies become zero under encryption, so no debt can be settled twice.
7. **`recordTotals(roomId, settled, gross, net, proof)`** stores the two public totals of a room that chose to publish them.
   Anyone can call it; the contract checks the signatures of Zama's key network.

## Decisions worth knowing

- **All or nothing.** Netting with one member missing changes everybody else's amounts, so a partial settlement would leave
  somebody unpaid. Refund everyone, then run again without the one who was short.
- **The outcome is decided under encryption, not by a callback.** Many confidential apps decrypt a "did it work" bit and act
  on it in a second transaction. Here the payout itself is an encrypted choice, so it never waits for a decryption.
- **One blocked member cannot stop the others.** If the token refuses a payout, the amount is kept for that member in
  `claimHeld`, which anyone can call and which pays only that member. If the refusal came from running out of FHE compute, the whole call reverts instead, because otherwise a caller
  could burn the compute first and turn every payout into a held one.
- **Rooms are listed on chain** (`getRoomsOf`), because most public BSC nodes drop event logs within hours. The app needs no indexer
  and no backend.
- **Rows freeze at the first payment.** From then on nobody can change what others have agreed to.
- **Carried-over rows are frozen from the start.** Otherwise two members could repeat a room with a different amount each time and
  find out what a third can pay. [PRIVACY.md](PRIVACY.md) says what is left of that attack.
- **A room has one second try at a time.** A member can replace one that still waits for payments, in a single step; whoever paid in
  gets the money back. Doing it in two steps would let a member that was left out take the place in between. Once the second try
  has closed, it is the one to go on from.

## What a member can still do to a room

- Until somebody pays in, a member can keep changing its row, and every change makes the others check again.
- Until everyone has paid in, any one member can call the room off.
- A member that was short can top up only until somebody settles the room, and any member may do that at once.
- Three members can carry a failed room over among themselves. The others then cannot carry it over too, and have to open a new room.
- A row that was entered only in the second try is lost if that one is called off. It has to be entered again.
- cUSDC sent to the contract by an ordinary transfer belongs to no room and cannot come back.

None of these moves anyone's money to somebody else.

## Costs

BSC allows 16,777,216 gas per transaction. Zama allows 20,000,000 units of FHE compute (HCU) per transaction, of which
5,000,000 in sequence. `contracts/test/Limits.t.sol` checks every step at every size from three to ten members against all
three limits.

The gas below is what the steps used in a rehearsal on a copy of BSC testnet, with Zama's real contracts and cUSDC. The compute comes
from the tests.

| Step, in a room of ten | Gas | FHE compute (HCU) |
|---|---|---|
| Enter a row of nine debts | 1,680,000 | 1,350,000 |
| Pay in; the last one also checks everybody | 1,010,000; 1,570,000 | 1,530,000; 2,080,000 |
| Settle | 5,150,000 | 7,720,000 |
| Run again, closed room | 12,740,000 | 4,950,000 |
| Run again, replacing one that nine had paid into | 15,720,000 | 10,220,000 |

The last line is why a room has ten members at most. With five members, settling takes 2.7 million gas.

## The app

React and Vite, no backend for the product itself. `app/src/chain` holds nearly everything that touches the chain. The check page has its own
file for reading logs and checking signatures without a wallet, `app/src/pages/checkChain.ts`.

| File | What it does |
|---|---|
| `fhe.ts` | The only file that uses Zama's SDK: encrypting, reading own values, reading as an auditor, public decryption with proof |
| `netroom.ts` | Reads rooms and sends transactions. Every call is simulated first, so a refusal shows up as a sentence and costs nothing |
| `wallet.ts` | Installed wallets (EIP-6963) and the guest wallet |
| `gas.ts` | Asks the Worker for test BNB for a guest wallet |

`worker/` is a small Cloudflare Worker. It serves the app with the headers that allow multi-threaded encryption and hands out
test BNB with limits. It never sees an amount.

## Others who work on this

- **[Cycles](https://cycles.money/prime)** clears obligations between trading firms, currently in an invitation-only pilot, and is more
  ambitious than Netroom: it looks for circles of debt in an open network. To do the sum it decrypts the obligations inside a
  hardware enclave: "Periodically, the TEE retrieves all encrypted intents and decrypts them within the secure enclave"
  ([whitepaper](https://arxiv.org/abs/2507.22309)). (A TEE is a sealed part of a processor.) The same paper leaves "practical implementations of MTCS", their netting
  method, "via MPC and/or homomorphic encryption for future work". Netroom does the simpler case that way: a closed group, no search for circles, and no
  debt is ever decrypted to work out the result.
- **Central banks and universities** have worked on private netting between banks for years, for example in
  [Project Ubin](https://www.mas.gov.sg/publications/monographs-or-information-paper/2021/project-ubin-phase-2). Section 4.3 of
  [this survey](https://drops.dagstuhl.de/entities/document/10.4230/LIPIcs.AFT.2023.12) gives an overview. In one design it describes, the
  members work out the result themselves, so that one of them can stall it with a wrong proposal. Here nobody works anything out:
  the contract does the sum, and all a member can do is not take part.
- **[Nettle](https://www.hackquest.io/projects/Nettele)** ([site](https://nettle-orpin.vercel.app),
  [source](https://github.com/JohnboscoE/nettle)) nets obligations between trading desks on the same chain and with
  the same tools, and ran two rounds on BSC testnet on 21 December 2026. Read on 27 December 2026: its contract
  refunds each member that paid in, by a confidential transfer of the encrypted amount, once a round reaches its
  `Refunding` phase, and a round reaches that phase after its deadline has passed and somebody calls `expire`. Its
  site describes one failure, two desks' books disagreeing: "the round fails and nothing moves". In the part of the
  contract we could read we found no way to settle the same debts again without the member that did not pay, and
  its pages do not mention one. Netroom's `settle` refunds everyone in the same call, without waiting for a
  deadline, and `rerun` carries the agreed rows into a room without that member, so nobody enters anything again.
- **[Netting](https://nettingx.vercel.app)** ([source](https://github.com/7maylord/netting)) and **[LOOP](https://loop-clearing.pages.dev)**
  ([source](https://github.com/Kingpeerless/LOOP)) cancel circles of debt between firms on the same chain and with the same tools. Read on
  31 December 2026: both find the smallest encrypted invoice in one circle and take it off every invoice there, and no money moves.
  In LOOP that is where it ends. In Netting a circle can have up to 16 invoices, a bot finds it, and what is left of each invoice is
  paid by itself. Netting also does something Netroom doesn't: strangers see invoices between throwaway wallets, not which firms trade.
  Netroom puts all debts of a group into one sum instead, so nobody has to find circles, and it settles what is left in the same
  step. On the eleven invoices of our start page, 37,860 dollars in all, the best single circle leaves 18,610 to pay. As many
  circles as you like, chosen as well as possible, leave 4,820. Everybody at once takes 3,130 and leaves no invoice open.
  `node scripts/circles.mjs` works it out.
- **FHE apps for splitting bills.** [FHESplit](https://taikai.network/ethrome/hackathons/2025/projects/cmgx06c9x01t1869716pd7hld/idea)
  encrypts the amounts, but lists who owes whom as public.

**Why not compute it among the members (MPC)?** It can be done. It usually needs the members, or servers they trust, online at the same time,
and still a payment afterwards. Here each member comes when it suits it, and the sum and the payment happen in the same place. We don't avoid
MPC altogether: Zama's network uses it to protect the decryption key.

**Why not a trusted clearer?** If a group has one it trusts, it should use it.

## What a mainnet version would need

- An outside audit of `Netroom.sol`, and a stable release of the FHE library.
- A confidential stablecoin whose issuer the members accept, since the issuer can see payments and block members.
- A written netting agreement between the members. Its hash goes into `terms`; the law of the members' countries decides
  whether netting holds if one of them goes bankrupt.
- Rooms with more than ten members would need `rerun` split over several transactions.
- Nothing in the contract has to change to move from chain 97 to chain 56. The Zama config it inherits covers both, and the token
  address is set at deployment.
