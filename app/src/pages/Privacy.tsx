import type { ReactNode } from 'react';
import { deployment, REPO } from '../chain/config';
import { Link } from '../lib/router';
import { AddressLink } from '../ui/bits';

const HEAD = ['Its own member', 'The firm on the other side', 'Other members', 'Anyone else, us included'];

/** Kept in step with PRIVACY.md and with test/Privacy.t.sol, which tries every value with every key. */
const READERS: [string, string, string, string, string][] = [
  ['One debt', 'Yes, the firm that owes', 'Yes, the firm that is owed', 'No', 'No'],
  ['A firm’s net amount', 'Yes', 'No', 'No', 'No'],
  ['What a firm paid in and got out', 'Yes', 'No', 'No', 'No'],
  ['Whether a firm was short', 'Yes', 'After closing, if it was not short itself', 'After closing, if they were not short themselves', 'No'],
  ['Whether the room settled', 'Yes', 'Yes', 'Yes', 'Only if the room publishes its totals'],
  ['The two totals', 'Only if published', 'Only if published', 'Only if published', 'Only if published'],
  ['A firm’s cUSDC balance', 'Yes', 'No', 'No', 'No'],
  ['Who is in the room, and when each firm acts', 'Yes', 'Yes', 'Yes', 'Yes'],
];

const LEAKS: [string, ReactNode][] = [
  [
    'Members can try out amounts on you, one room after another',
    'Two members working together can enter a different debt to you in every new room, make the room fail, and see each time whether your payment covered. That narrows down your net amount or your balance. One member alone can do it more slowly. It only works while you keep entering your debts and paying in. If rooms with the same group keep failing, stop.',
  ],
  ['After a failed room, its members know who was short', 'Every member that was not short itself can read it, because the others have to know whom to go on without.'],
  ['Being in a room is public', 'So is every step: entering debts, replacing them, paying in, calling the room off, starting again. A room hides who owes whom and how much, not that these firms deal with each other.'],
  [
    'Moving money in and out of cUSDC is public',
    'Wrapping USDC into cUSDC and unwrapping it show the amount. A firm that wraps for one room and unwraps everything after it gives its net amount away. Keep more than you need, in round amounts, and don’t unwrap right after a room.',
  ],
  [
    'Paying in twice says something',
    'Only a firm that owed more than it had needs a second payment. If it wrapped more money in between, others can narrow down how much it owed. The app compares your balance with your net amount before the first payment.',
  ],
  ['A wallet that never held cUSDC cannot have paid', 'If its room settles, everyone knows that it was not a net payer.'],
  [
    'Members can pool what they know',
    'If a room publishes its totals, members who hold all seats but two can work out what the last two owe each other in total. One firm can hold several seats. A room that is started again with fewer members still publishes if four are left, so look at who is in it before you pay in.',
  ],
  ['Starting again suggests that the first try failed', 'It also shows who was left out, even in a room that publishes nothing. It is no proof: any member can start again, also after a room that settled.'],
  ['Reading rights are for ever', 'If you correct a debt, the other firm can still read the old entry. Whoever gets hold of your key can read your old rooms.'],
  ['Anyone who can read a number can pass it on', 'Even with a proof signed by Zama’s network. No contract can stop that.'],
];

export default function Privacy() {
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>Who sees what</h1>
        <p className="muted" style={{ fontSize: 19 }}>
          The contract decides who can open which number. Our tests try to open every number with every member’s key and with a stranger’s, and compare the result with this table.
        </p>
      </div>

      <div className="stack wide">
        <table className="plain-table stack-table">
          <thead>
            <tr>
              <th scope="col">Can this be read by</th>
              {HEAD.map((head) => (
                <th scope="col" key={head}>
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {READERS.map(([value, ...cells]) => (
              <tr key={value}>
                <th scope="row">{value}</th>
                {cells.map((cell, i) => (
                  <td key={HEAD[i]} data-label={HEAD[i]} className={cell === 'No' ? 'muted' : undefined}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <p style={{ maxWidth: '44em' }}>
          A firm can also let somebody, such as its accountant, read everything it can read in its rooms. That is <Link href="/auditor">the auditor view</Link>. That it did so is public.
        </p>
      </div>

      <section className="stack wide" style={{ marginTop: 56 }}>
        <h2>What can still give you away</h2>
        <dl className="facts" style={{ maxWidth: '46em' }}>
          {LEAKS.map(([title, text]) => (
            <div key={title}>
              <dt>
                <strong>{title}</strong>
              </dt>
              <dd className="muted">{text}</dd>
            </div>
          ))}
        </dl>
        <p className="muted" style={{ maxWidth: '46em' }}>
          <a href={`${REPO}/blob/main/PRIVACY.md`}>The full list, with four rarer cases</a>, is next to the source code.
        </p>
      </section>

      <section className="stack wide" style={{ marginTop: 56 }}>
        <h2>Whom you have to trust</h2>
        <dl className="facts" style={{ maxWidth: '46em' }}>
          <div>
            <dt>
              <strong>Zama’s key network</strong>
            </dt>
            <dd className="muted">Several independent parties hold parts of the key. Enough of them acting together could open everything, and whoever may upgrade Zama’s contracts could change who can read.</dd>
          </div>
          <div>
            <dt>
              <strong>Zama’s relayer</strong>
            </dt>
            <dd className="muted">It sees which address opens which value, and when, but not the value. These requests also pass through Zama’s own chain, so assume that others can see them too.</dd>
          </div>
          <div>
            <dt>
              <strong>The issuer of the token</strong>
            </dt>
            <dd className="muted">
              Rooms settle in cUSDC{deployment && <> (<AddressLink address={deployment.token}>Zama’s test token</AddressLink>)</>}. Its owner can see what each firm had to pay in, got out and holds, can pause the token
              or block a firm, and can change how the token works. It cannot see a single debt.
            </dd>
          </div>
          <div>
            <dt>
              <strong>The page you are looking at</strong>
            </dt>
            <dd className="muted">
              Your browser sees what you type and what you open. This page sends amounts only encrypted, and none of them to us. Our server hands out the page and test BNB, and keeps the table behind an invite link for a day. The firms’ names and addresses at that table are encrypted with a key that is only in the link, so it can’t read or change them. It also keeps the address of each wallet it paid, and a salted hash of your IP address until midnight UTC. Our host’s restore history can still hold that hash for 30 days.
            </dd>
          </div>
          <div>
            <dt>
              <strong>Not us, for your money</strong>
            </dt>
            <dd className="muted">
              The contract has no owner, no fee and no way to change it. Money can only leave it to the firms in the room. Until everyone has paid in, one firm can stop a room. It cannot take or trap anyone’s money.
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
