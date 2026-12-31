# Who can read what

Netroom's promise in one line: **a debt can be read by the two firms it is between, and by nobody else unless one of them
lets them.**

This page lists every value the contract keeps, who can open it, and what still leaks around it. The table is
not a statement of intent: `contracts/test/Privacy.t.sol` tries to open every value with every member's key, with
a stranger's and with the deployer's, in a settled, a refunded and a published room, and compares the result with
the table. `contracts/test/Leaks.t.sol` holds the attacks we tried, both those that now fail and those that show a
limit we cannot remove.

## The table

| Value | Its own member | The other side of the debt | Other members | Room opener, website, public | cUSDC's owner |
|---|---|---|---|---|---|
| One debt (`lines`) | yes, the debtor | yes, the creditor | no | no | no |
| Net to pay, net to receive (`toPay`, `toReceive`) | yes | no | no | no | what a firm has to pay in, also if it is short; what it is due only once it is paid |
| Paid in, paid out, held payout | yes | no | no | no | yes |
| Paid in full (`ok`) | yes | no | no | no | can work it out |
| Who paid in full (`whoPaid`, set on closing) | yes, if it paid in full itself or had nothing to pay; otherwise it reads as empty | same rule | same rule | no | can work it out |
| Everyone paid, so the room settles (`settledOk`), from the moment everybody has paid in | yes | yes | yes | only if the room publishes, after closing | can work it out |
| The two totals (`gross`, `net`) | only if published | only if published | only if published | only if published, and 0 if the room did not settle | `net`: can add it up in every room. `gross`: only if published |
| cUSDC balance | yes | no | no | no | yes |
| Members, opener, deadline, terms hash, who entered, paid in, closed, called off or ran again, and when; that a payout was held back and collected | public | public | public | public | public |
| Whom a member lets read on its behalf | public | public | public | public | public |

Zama's key network holds the decryption key in parts. Enough of its operators acting together could open any of
the above.

Two details of the implementation:

- In a room that publishes its totals, the running `net` is the first payer's own `toPay` until the second member
  pays in. That member could already read it. From the second payment on, no member can.
- A room that does not publish never adds up its totals. The single entries are still on chain, encrypted.

## Why these choices

**Why does a firm that is owed money also pay in?** If only debtors paid, the list of payers would be public. So every
member makes the same call, and those who are due money pay in an encrypted zero. The logs and the gas of a payer
and a receiver are the same (`test_payerAndReceiverLookAlikeWhenTheyFund`, `test_gasDoesNotDependOnTheAmounts`).

**Why does the payment not fail when the balance is too small?** A failed transaction would tell everyone that the firm
is short. The token moves nothing, the call succeeds, and until the room closes only the firm itself can read that it was short.

**Why can't members see each other's `ok` before closing?** In our first version they could. A review showed that a member
could use it to find another firm's net debt to the cent: change what you say you owe it, watch whether its payment
still covers, call the room off, repeat. Now a member's `ok` stays closed to the others. After the room closed, every member
that paid in full can read who was short, because it has to know whom to leave out. A member that had nothing to pay counts as
paid in full, so it learns this without putting up money. The old attack is kept as a test that has to fail.

**Why can't debts be changed after they were carried over?** A room that failed can be run again without anybody entering
anything. If the entries could change in between, two members could repeat a room with a different amount each time and find
out what a third can pay. So carried-over debts stay as they are. Correcting one takes a new room, in which every firm enters
and checks its debts again. The attack is still possible that way, see point 1 below.

**Why at least three members, and four to publish?** With two, each knows everything about the other anyway. With three,
published totals would let each member work out what the other two owe each other.

## What can still give you away

1. **Members can try out amounts on you, one room after another.** Two members working together, or one firm with two seats, can
   find another firm's net debt, or how much cUSDC it holds. One of them says it owes the other money it does not have, so the
   room fails and nobody loses anything. The other says each time that it owes you a different amount, and sees whether your
   payment covered. One member alone can do a slower version: it raises what it says it owes you a little each time, until your
   payment covers. Both need a new room for every try, in which you enter your debts and pay in again. If rooms with the same
   group keep failing, stop.
2. **After a room failed, its members know who was short.** All that paid in full, or had nothing to pay, can read it. If a firm
   that was short can pay once another firm is left out, they also know that it owed that firm more than it was owed by it.
3. **Being in a room is public**, and so is every step in it. A room does not hide that these firms deal with each other.
4. **Moving USDC into cUSDC and back is public, with amounts.** If you wrap for one room and unwrap everything after it, the
   difference is your net position. Keep more than you need, in round amounts, and don't unwrap right after a room.
5. **Paying in twice** shows that the first payment fell short, so that the firm is a net payer. If it wrapped more cUSDC in
   between, its net debt is more than it held before and, if the room settles, at most what it held after. Both can be public.
   The members see this before the room closes: they can read whether everyone has paid as soon as the last one has paid in,
   and the earlier answer stays readable. The app compares your balance with your net amount before the first payment for this
   reason.
6. **A wallet that never held cUSDC cannot have paid.** If its room settles, everyone knows it was not a net payer.
7. **Members can pool what they know.** In a room that publishes its totals, members who hold all seats but two can work
   out what the last two owe each other in total, and often each amount. One firm can hold several seats, so only
   publish among firms you know. Running a room again with fewer members keeps the choice to publish as long as four are left,
   and the totals are then about that smaller group. Look at who is left before you pay in; the app shows it. All members but
   one, together, know everything about the last one. That is true of any netting, because each of its debts has one of them on
   the other side.
8. **A published total tells each member how much the others owe among themselves**, including whether it is nothing.
9. **Running a room again suggests to everyone that the first one did not settle**, and that whoever was left out was short, also
   in a room that publishes nothing. It is no proof: any member can also run a settled room again, where all debts are then zero,
   or leave out a firm that paid. Members who mind can open an unrelated room and enter their debts again.
10. **Reading rights are for ever.** If you replace an entry, the other firm can still read the old one. Whoever gets hold
    of a member's key later can read its old rooms.
11. **Anyone who can read a value can pass it on**, also with a proof signed by Zama's network. No contract can prevent it.
12. **The terms hash is public.** If it is the hash of something easy to guess, it can be guessed. The same hash in several
    rooms links them.
13. **An auditor's view covers all of a member's rooms**, also future ones, until the date you set. It includes what other firms
    owe you, and they are not asked. That you gave it is public. Ending it stops new reads; it does not make anyone forget.
14. **A direct caller can give an amount away.** Our app encrypts every entry anew in the browser. A contract that passes an
    amount it encrypted on chain from a plain number makes that amount public, and an entry left empty is visibly zero. The same
    encrypted value used twice shows everyone that the two amounts are equal.

## Whom you have to trust

- **Zama's key network and protocol contracts**, which can be upgraded by Zama.
- **Zama's relayer** sees which address opens which value, and when, but not the value. These requests also pass through Zama's own
  chain, so assume that others can see them too.
- **The issuer of the token.** cUSDCMock on BSC testnet has an owner who can see what each member paid in, was paid and holds,
  and what a short member should have paid. It can pause the token, block an address and replace the token's code. It cannot see a
  single debt. A blocked member's payout is kept in the
  contract for it and does not stop the others.
- **The page you load.** Encryption and decryption happen in your browser. The page sends amounts only encrypted, and none to us. Our
  server hands out the static files and test BNB for guest wallets. To limit that, it keeps the address of each wallet it paid, and
  a salted hash of the IP address until midnight UTC. Our host's restore history can still hold that hash for 30 days.
- **An invite link.** Whoever has the link can take a seat at the table and see who else sits there, so send it only to the firms you
  mean, and look at the list before you open the room. Our server keeps the table for a day. Each firm's address and name are
  encrypted in its browser with a key that is only in the link, after the `#`, which browsers don't send. So the server can't read
  them, and it can't put in another firm. That matters because a member can read what the others owe it. The server does see how
  many firms sit at a table, and when they came. Once the room is open, its members' addresses are public anyway; the names are not.
- **Not us, for your money.** Netroom has no owner, no upgrade path and no fee. Money can only go back to members. Until
  everyone has paid in, one member can stop a room. If a full room cannot be settled for some reason, anyone can have it refunded
  from 30 days after its deadline.

## The practice room

The four practice firms are contracts we wrote. The smallest amount of each of their debts is in
`contracts/src/practice/PracticeDesk.sol`; up to 1,023 dollars per debt are drawn at random under encryption, and where the
smallest amount is zero, nobody can tell whether that firm owes anything in a given room. Practice
rooms publish their totals, so the amounts there are only roughly hidden. They exist to show the steps with test money.
