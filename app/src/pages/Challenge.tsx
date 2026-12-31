import { useState } from 'react';
import { deployment, UNIT } from '../chain/config';
import { money } from '../lib/money';
import { Link } from '../lib/router';
import { SHOWCASE, SHOWCASE_NAMES as NAMES } from '../lib/showcase';
import { debtsOf, useBreakIn, type Way } from '../lib/useBreakIn';
import { useRoom } from '../lib/useRoom';
import { ProblemNote } from '../ui/bits';
import { Asking, DebtGrid, Outcome, SealedCell } from '../ui/BreakIn';
import { Table, type Debt, type NetFlow } from '../ui/Table';

const seats = NAMES.map((_, i) => i);
const debts: Debt[] = seats.flatMap((from) => seats.filter((to) => to !== from).map((to) => ({ from, to })));
const nets: NetFlow[] = seats.map(() => ({}));
const OWED = Number(SHOWCASE.gross / UNIT);
const STEP = 500;

/** The first minute: guess how little settles a real room, then try to read its debts. */
export function Challenge() {
  const [stage, setStage] = useState<'guess' | 'answer' | 'attack'>('guess');
  const [guess, setGuess] = useState(Math.round(OWED / 2 / STEP) * STEP);
  if (stage === 'attack') return <Attack />;
  const guessing = stage === 'guess';
  return (
    <figure className="table-figure" data-stage={stage}>
      <Table
        names={NAMES}
        debts={debts}
        nets={nets}
        view={guessing ? 'debts' : 'net'}
        centre={{ big: money(SHOWCASE.net), small: 'paid in total' }}
        description={guessing ? 'Five firms around a table with an encrypted debt between every two of them.' : 'The same five firms, each with a single encrypted payment to the middle.'}
      />
      <figcaption className="play">
        {guessing ? (
          <>
            <p className="question" id="guess-question">
              These firms owe each other {money(SHOWCASE.gross)} dollars. How little has to be paid to settle all of it?
            </p>
            <p className="small aside">A real room on BSC testnet. There is an arrow between every two firms because a debt of zero is sealed too.</p>
            <div className="guess">
              <input
                type="range"
                min={0}
                max={OWED}
                step={STEP}
                value={guess}
                aria-labelledby="guess-question"
                aria-valuetext={`${money(BigInt(guess) * UNIT)} dollars`}
                onChange={(event) => setGuess(Number(event.target.value))}
              />
              <output>{money(BigInt(guess) * UNIT)}</output>
            </div>
            <div className="actions">
              <button className="button on-ink" onClick={() => setStage('answer')}>
                That's my guess
              </button>
            </div>
          </>
        ) : (
          <div className="play-answer stack" aria-live="polite">
            <p className="question">{verdictOn(guess)}</p>
            <p>Most of the debt runs in circles and cancels out. A contract worked that out without reading a single debt. Do you believe that?</p>
            <div className="actions">
              {deployment && (
                <button className="button on-ink" onClick={() => setStage('attack')}>
                  No. Let me read them
                </button>
              )}
              <Link href="/practice" className="button on-ink-plain">
                Yes. Give me a seat
              </Link>
            </div>
          </div>
        )}
      </figcaption>
    </figure>
  );
}

function verdictOn(guess: number) {
  const answer = Number(SHOWCASE.net / UNIT);
  const said = money(BigInt(guess) * UNIT);
  const needed = money(SHOWCASE.net);
  if (Math.abs(guess - answer) <= 1_000) return `${needed}. You said ${said}, which is very close.`;
  return guess > answer ? `${needed} is enough. You said ${said}.` : `Not quite that little: it takes ${needed}. You said ${said}.`;
}

function Attack() {
  const { room, problem, refresh } = useRoom(SHOWCASE.id, 60_000);
  const { attempts, last, busy, attack } = useBreakIn(room);
  const grid = attempts.stranger && last !== 'anyone' ? attempts.stranger : attempts.anyone;
  const asking = busy !== undefined && busy !== 'published';
  const total = room ? debtsOf(room).length : 20;
  const button = (way: Way, label: string, first?: boolean) => (
    <button className={`button ${first ? 'on-ink' : 'on-ink-plain'}`} disabled={!room || Boolean(busy)} onClick={() => void attack(way)}>
      {label}
    </button>
  );
  return (
    <figure className="table-figure" data-stage="attack">
      <div className="play" style={{ borderTop: 0 }}>
        <p className="question">
          Every debt in <Link href={`/check/${SHOWCASE.id}`}>room {SHOWCASE.id.toString()}</Link>, straight from the chain. Read one.
        </p>
        <DebtGrid
          names={NAMES}
          label="The debts of room 1, encrypted"
          cell={(from, to) => {
            const handle = room?.lines[from][to];
            return <SealedCell handle={handle} asking={asking || !room} verdict={handle && grid?.answer.verdicts[handle]} delay={(from * 5 + to) * 22} />;
          }}
        />
      </div>
      <figcaption className="play">
        <ProblemNote problem={room ? undefined : problem} onRetry={() => void refresh()} />
        <div className="stack" aria-live="polite">
          {busy ? (
            <Asking>{busy === 'published' ? "Asking Zama's network for the totals" : `Asking Zama's network for all ${total}`}</Asking>
          ) : last ? (
            <Outcome key={last} attempt={attempts[last]!} />
          ) : (
            <p>Zama's network holds the only way to open them. Your browser will ask it directly. No wallet, no fee.</p>
          )}
        </div>
        <div className="actions">
          {!attempts.anyone && button('anyone', `Ask for all ${total}`, true)}
          {attempts.anyone && !attempts.published && button('published', 'Ask for the totals instead', true)}
          {attempts.anyone && !attempts.stranger && button('stranger', "Try a stranger's key")}
          {attempts.published && (
            <Link href="/practice" className="button on-ink">
              Take a seat yourself
            </Link>
          )}
          {attempts.anyone && (
            <Link href="/break-in" className="button on-ink-plain">
              More ways in
            </Link>
          )}
        </div>
      </figcaption>
    </figure>
  );
}
