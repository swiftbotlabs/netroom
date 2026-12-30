import { useEffect, useState, type ReactNode } from 'react';
import type { Hex } from 'viem';
import type { Verdict } from '../chain/relayer';
import { count } from '../chain/relayer';
import { isEmpty } from '../chain/netroom';
import { money, percent, shortAddress } from '../lib/money';
import type { Attempt, Way } from '../lib/useBreakIn';
import { Spinner } from './bits';
import './breakIn.css';

const firstWord = (name: string) => (name.startsWith('0x') ? name.slice(0, 6) : name.split(' ')[0]);

/** The debts of a room as a small grid. A cell is a number, a sealed value, or what the network said about it. */
export function DebtGrid({ names, label, cell }: { names: string[]; label: string; cell: (from: number, to: number) => ReactNode }) {
  return (
    <div className="scroll-x" tabIndex={0} role="region" aria-label={label}>
      <table className="debt-grid">
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Who owes</span>
            </th>
            {names.map((name, i) => (
              <th scope="col" key={i} title={name}>
                <span className="visually-hidden">to </span>
                {firstWord(name)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {names.map((name, from) => (
            <tr key={from}>
              <th scope="row" title={name}>
                {firstWord(name)}
                <span className="visually-hidden"> owes</span>
              </th>
              {names.map((_, to) => (
                <td key={to}>{from === to ? null : cell(from, to)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SealedCell({ handle, verdict, asking, delay = 0 }: { handle?: Hex; verdict?: Verdict; asking?: boolean; delay?: number }) {
  if (handle && isEmpty(handle)) return <span className="cell none">–</span>;
  const said = !asking && verdict;
  const state = asking ? 'asking' : said || 'sealed';
  const text = { asking: handle?.slice(2, 8), sealed: handle?.slice(2, 8) ?? 'sealed', refused: 'refused', opened: 'opened', allowed: 'yours', unclear: '?' }[state];
  return (
    <span className={`cell ${state}`} style={{ animationDelay: `${delay}ms` }} title={handle}>
      {!said && <span className="visually-hidden">Encrypted amount </span>}
      <span>{text}</span>
    </span>
  );
}

/** Seconds since the request went out, so that waiting looks like waiting for somebody. */
export function Asking({ children }: { children: ReactNode }) {
  const [tenths, setTenths] = useState(0);
  useEffect(() => {
    const began = Date.now();
    const timer = setInterval(() => setTenths(Math.floor((Date.now() - began) / 100)), 100);
    return () => clearInterval(timer);
  }, []);
  return (
    <p className="asking">
      <Spinner />
      <span>{children}</span>
      <span className="mono" aria-hidden="true">
        {(tenths / 10).toFixed(1)} s
      </span>
    </p>
  );
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} seconds`;

const ASKED: Record<Way, string> = {
  anyone: 'Asked as anyone',
  stranger: "Asked with a stranger's key",
  member: 'Asked with your own key',
  published: 'Asked for the published totals',
};

/** What came of one attempt, in words that claim no more than the answer shows. */
export function Outcome({ attempt }: { attempt: Attempt }) {
  const { way, answer, as, totals, signed } = attempt;
  const asked = Object.keys(answer.verdicts).length;
  const refused = count(answer, 'refused');
  const opened = count(answer, 'opened');
  const yours = count(answer, 'allowed');
  let tone = 'unclear';
  let title = 'No clear answer, so this proves nothing';
  let text: ReactNode = "Zama's network didn't say yes or no. Please try again in a moment.";

  if (way === 'published' && totals) {
    tone = 'opened';
    title = totals.settled ? `Opened: ${money(totals.gross)} owed, ${money(totals.net)} paid` : 'Opened: this room did not settle';
    text = (
      <>
        The same request, another answer, after {seconds(answer.ms)}. The contract opened these totals when the room closed, and nothing else.{' '}
        {totals.settled && `${percent(totals.gross - totals.net, totals.gross)}% less money had to move. `}
        {signed === true && "Zama's contract on BNB Smart Chain has just checked the signatures on them."}
        {signed === false && "Zama's contract on BNB Smart Chain does not accept the signatures on them. Don't rely on these numbers."}
      </>
    );
  } else if (way !== 'published' && opened > 0) {
    tone = 'broken';
    title = `${opened} of ${asked} opened. That should not happen`;
    text = 'You have found a real fault. Please report it: the source code link is at the bottom of this page.';
  } else if (way === 'member' && refused > 0) {
    tone = 'refused';
    title = `Refused: ${refused} debts between other firms`;
    text = (
      <>
        {yours > 0 && `The other ${yours} are lines about you, and the network had nothing against those. `}
        You sit in this room and it still told you no, after {seconds(answer.ms)}.
      </>
    );
  } else if (refused > 0 && refused === asked) {
    tone = 'refused';
    title = `Refused, all ${asked}. You have read none`;
    text =
      way === 'stranger' ? (
        <>
          We made the key {as && <span className="mono">{shortAddress(as)}</span>} for this and signed the request with it. Zama's network said no after {seconds(answer.ms)}.
        </>
      ) : (
        <>Zama's network said no after {seconds(answer.ms)}. This was a real request from your browser, for real amounts on the chain.</>
      );
  } else if (refused > 0) {
    title = `Refused: ${refused} of ${asked}`;
    text = 'The network named only some of them, so this says nothing about the others.';
  }

  return (
    <div className={`outcome ${tone}`} data-way={way} data-tone={tone}>
      <span className="outcome-kind">{ASKED[way]}</span>
      <strong>{title}</strong>
      <span>{text}</span>
      <details>
        <summary>The network's own words</summary>
        <p className="mono">
          {answer.httpStatus && `HTTP ${answer.httpStatus} `}
          {answer.label && `${answer.label}: `}
          {answer.said}
        </p>
      </details>
    </div>
  );
}
