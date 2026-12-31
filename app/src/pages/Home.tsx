import { useState } from 'react';
import { UNIT } from '../chain/config';
import { afterBestCircle, afterEveryCircle, gross as grossOf } from '../lib/circles';
import { FIRMS, gross, invoices, nets, owes, paid, payers } from '../lib/example';
import { EXAMPLE } from '../lib/exampleDebts';
import { money } from '../lib/money';
import { Link } from '../lib/router';
import { Amount, Sealed, Segments } from '../ui/bits';
import { Challenge } from './Challenge';

const WORDS: Record<number, string> = { 2: 'Two', 3: 'Three', 11: 'Eleven', 12: 'Twelve' };

export function Home() {
  return (
    <>
      <Hero />
      <Numbers />
      <Lenses />
      <Why />
      <Steps />
      <Limits />
    </>
  );
}

function Hero() {
  return (
    <section className="hero">
      <div className="wrap">
        <div className="hero-text">
          <h1>Settle what you all owe each other. Show nobody your books.</h1>
          <p className="lead">Firms that owe each other in circles settle everything with one small payment each. Netroom works out who pays what without reading a single debt.</p>
          <div className="actions">
            <Link href="/practice" className="button">
              Settle a room yourself
            </Link>
            <Link href="/break-in" className="button plain">
              Try to read their books
            </Link>
          </div>
        </div>
        <Challenge />
      </div>
    </section>
  );
}

const oneCircle = grossOf(afterBestCircle(EXAMPLE));
const everyCircle = grossOf(afterEveryCircle(EXAMPLE));
const WAYS = [
  { label: 'Pay every invoice', left: Number(gross / UNIT), note: `${invoices} payments` },
  { label: 'Cancel the best circle first', left: oneCircle, note: 'then pay the rest one by one' },
  { label: 'Cancel every circle there is', left: everyCircle, note: 'if somebody finds the best ones' },
  { label: 'Everybody at once, as in Netroom', left: Number(paid / UNIT), note: `${WORDS[payers]?.toLowerCase() ?? payers} firms pay, nothing stays open`, ours: true },
];

/** The same debts, settled in four ways. Made-up invoices, because in a real room nobody can show them. */
function Numbers() {
  return (
    <section className="section">
      <div className="wrap stack wide">
        <div className="section-head">
          <h2>Cancelling circles is good. Settling everybody at once is better.</h2>
          <p>
            Firms in a supply chain often owe each other in circles. In the room above the invoices are sealed, so here is a made-up group with {WORDS[invoices]?.toLowerCase() ?? invoices}{' '}
            open ones that you can add up yourself: {money(gross)} dollars in all. How much still has to be paid?
          </p>
        </div>
        <ul className="four-ways">
          {WAYS.map(({ label, left, note, ours }) => (
            <li key={label} data-ours={ours}>
              <span className="way-label">{label}</span>
              <span className="way-bar" aria-hidden="true">
                <span style={{ width: `${(left / WAYS[0].left) * 100}%` }} />
              </span>
              <span className="way-left mono">{money(BigInt(left) * UNIT)}</span>
              <span className="way-note small muted">{note}</span>
            </li>
          ))}
        </ul>
        <details className="small">
          <summary>The {WORDS[invoices]?.toLowerCase() ?? invoices} invoices</summary>
          <ul className="invoices">
            {FIRMS.flatMap((from, i) =>
              FIRMS.flatMap((to, j) =>
                EXAMPLE[i][j] ? (
                  <li key={`${i}-${j}`}>
                    {from} owes {to} <span className="mono">{money(owes(i, j))}</span>
                  </li>
                ) : (
                  []
                ),
              ),
            )}
          </ul>
        </details>
      </div>
    </section>
  );
}


type Eyes = 'stranger' | 'member' | 'settled';
const BIRCH = 2;

/** The made-up group through three pairs of eyes. */
function Lenses() {
  const [eyes, setEyes] = useState<Eyes>('stranger');
  const reads = (from: number, to: number) => eyes === 'member' && (from === BIRCH || to === BIRCH);
  const says: Record<Eyes, string> = {
    stranger: 'Anyone on the internet, and we who run this website, see that the five firms share a room. Every amount is sealed, also the zeros, so nobody can tell who owes whom.',
    member: 'Birch Freight reads what it owes, what it is owed, and its own net amount. The debts between the other firms stay sealed for it.',
    settled: 'If the room was opened that way, two totals become public after settling, with a proof. No single debt ever does.',
  };
  return (
    <section className="section">
      <div className="wrap stack wide">
        <div className="section-head">
          <h2>One room, three pairs of eyes</h2>
          <p>These are the same eleven invoices, now in a room. Netting only works if someone sees all the debts at once. Here that someone is a contract that computes on them while they stay encrypted.</p>
        </div>
        <Segments
          label="Who is looking"
          value={eyes}
          onChange={setEyes}
          options={[
            { value: 'stranger', label: 'Anyone' },
            { value: 'member', label: 'Birch Freight' },
            { value: 'settled', label: 'Published totals' },
          ]}
        />
        <p style={{ maxWidth: '46em' }} aria-live="polite">
          {says[eyes]}
        </p>
        <div className="scroll-x" tabIndex={0} role="region" aria-label="Debts in the example room">
          <table className="book">
            <thead>
              <tr>
                <th scope="col">Owes</th>
                {FIRMS.map((firm) => (
                  <th scope="col" key={firm}>
                    to {firm}
                  </th>
                ))}
                <th scope="col">Net</th>
              </tr>
            </thead>
            <tbody>
              {FIRMS.map((firm, from) => (
                <tr key={firm}>
                  <th scope="row">{firm}</th>
                  {FIRMS.map((_, to) => (
                    <td key={to} className={from === to ? 'self' : undefined}>
                      {from === to ? '·' : reads(from, to) ? <Amount value={owes(from, to)} fresh /> : <Sealed />}
                    </td>
                  ))}
                  <td>
                    {eyes === 'member' && from === BIRCH ? (
                      <Amount value={nets[from].amount!} tone={nets[from].amount! < 0n ? 'out' : 'in'} fresh />
                    ) : (
                      <Sealed />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="big-pair">
          <div>
            <span className="muted">Owed in total</span>
            <span className="big-number">{eyes === 'settled' ? <Amount value={gross} fresh /> : <Sealed />}</span>
          </div>
          <div>
            <span className="muted">Paid in total</span>
            <span className="big-number">{eyes === 'settled' ? <Amount value={paid} fresh /> : <Sealed />}</span>
          </div>
        </div>
        <p>
          <Link href="/privacy">The full list of who can read what, and what still leaks</Link>
        </p>
      </div>
    </section>
  );
}

function Why() {
  return (
    <section className="section">
      <div className="wrap two">
        <div className="section-head" style={{ marginBottom: 0 }}>
          <h2>Why it had to be encrypted</h2>
          <p>The arithmetic is old and simple. The hard part is who gets to see the list.</p>
        </div>
        <div className="facts">
          <div>
            <strong>An operator sees everything</strong>
            <span className="muted">
              It works where firms accept that. In Slovenia they tell a public agency whom they owe, and it{' '}
              <a href="https://www.ajpes.si/Bonitetne_storitve/Vecstranski_pobot/Porocila" target="_blank" rel="noreferrer">
                cancelled 57.9 million euros
              </a>{' '}
              of debts in 2025. Many groups have nobody they would all tell.
            </span>
          </div>
          <div>
            <strong>A public blockchain shows everything</strong>
            <span className="muted">Put the invoices on chain and every competitor can read who buys from whom, and for how much.</span>
          </div>
          <div>
            <strong>Hiding the payment is not enough</strong>
            <span className="muted">A private transfer hides one payment between two firms. Netting needs numbers from all of them in one sum, and none of them may see the others' numbers.</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function Steps() {
  return (
    <section className="section">
      <div className="wrap">
        <div className="section-head">
          <h2>How a room runs</h2>
        </div>
        <ol className="steps">
          <li>
            <h3>Enter</h3>
            <p>Each firm enters what it owes every other member. The amounts are encrypted in its own browser.</p>
          </li>
          <li>
            <h3>Agree</h3>
            <p>Each firm reads the lines that are about it. Nobody is paid until every member has agreed to the same version of the list.</p>
          </li>
          <li>
            <h3>Pay in</h3>
            <p>Every firm makes one payment in cUSDC, a dollar token with encrypted amounts. A firm that is due money pays in an encrypted zero, so the payments all look alike.</p>
          </li>
          <li>
            <h3>Settle</h3>
            <p>If every payment is there, everyone is paid at once. If one is short, everyone gets their money back, and three or more of the others can go on without that firm.</p>
          </li>
        </ol>
      </div>
    </section>
  );
}

function Limits() {
  return (
    <section className="section">
      <div className="wrap two">
        <div className="section-head" style={{ marginBottom: 0 }}>
          <h2>What it does not do</h2>
          <p>We would rather you read this here than find out later.</p>
          <p>
            <Link href="/practice" className="button">
              Try a practice room
            </Link>
          </p>
        </div>
        <ul className="list">
          <li>It hides amounts and who owes whom. It does not hide that these firms are in a room together.</li>
          <li>It settles debts the members agree on. It does not prove that an invoice is real or decide a dispute.</li>
          <li>Moving USDC into cUSDC and back is public. A firm that moves the exact amount in and out around a room gives its net away.</li>
          <li>Members who pool what they know can work out more than one member can alone.</li>
          <li>It runs on a test network with test money, and no outside firm has audited it.</li>
        </ul>
      </div>
    </section>
  );
}
