import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { deployment } from '../chain/config';
import { explain, type Problem } from '../chain/errors';
import { roomCount, type Room } from '../chain/netroom';
import { openBook, readOpenBook } from '../chain/openBook';
import { count } from '../chain/relayer';
import { FIRMS, invoices } from '../lib/example';
import { money, shortAddress } from '../lib/money';
import { go, Link } from '../lib/router';
import { useSession } from '../lib/session';
import { SHOWCASE } from '../lib/showcase';
import { debtsOf, useBreakIn, type Way } from '../lib/useBreakIn';
import { useRoom } from '../lib/useRoom';
import { AddressLink, Busy, ProblemNote, Spinner } from '../ui/bits';
import { Asking, DebtGrid, Outcome, SealedCell } from '../ui/BreakIn';
import { practiceName } from './Check';

export default function BreakIn({ id }: { id: bigint }) {
  const { room, missing, problem, refresh } = useRoom(deployment ? id : undefined, 20_000);
  const { wallet, nameOf } = useSession();
  const names = useMemo(() => room?.members.map((m) => (room.practice ? practiceName(nameOf(m), m) : nameOf(m) === shortAddress(m) ? shortAddress(m) : nameOf(m))) ?? [], [room, nameOf]);
  const breakIn = useBreakIn(room, wallet);
  const { attempts, busy, attack, seat } = breakIn;
  const book = useOpenBook();

  if (!deployment) return <Frame title="Not live yet">Netroom has not been deployed to BNB Smart Chain testnet yet.</Frame>;
  if (missing) return <Frame title={`There is no room ${id}`}>Rooms are numbered from 1, in the order in which they were opened.</Frame>;

  const debts = room ? debtsOf(room) : [];
  const both = () => {
    void book.read();
    void attack('anyone');
  };
  // The grid shows the last attempt that was about the debts.
  const shown = breakIn.last && breakIn.last !== 'published' ? attempts[breakIn.last] : (attempts.anyone ?? attempts.member ?? attempts.stranger);
  const readHere = count(shown?.answer, 'opened');
  const clear = shown && !busy && count(shown.answer, 'unclear') === 0 && Object.keys(shown.answer.verdicts).length > 0;

  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>Try to read their books</h1>
        <p className="muted" style={{ fontSize: 19 }}>
          {openBook
            ? 'Two rooms of firms that owe each other money. One is in an ordinary contract and one is in Netroom. Send a bot to read both.'
            : `Every debt in room ${id} is on a public blockchain. Your browser asks Zama's network to open them, and shows you what it says.`}
        </p>
        <div className="actions">
          <button className="button" disabled={!debts.length || Boolean(busy) || book.busy} onClick={openBook ? both : () => void attack('anyone')}>
            <Busy busy={busy === 'anyone' || book.busy} label="Reading…">
              {openBook ? 'Send the bot' : `Ask for all ${debts.length || ''} debts`}
            </Busy>
          </button>
          <span className="small muted">No wallet, no fee. It only reads.</span>
        </div>
      </div>

      <div className="stack wide">
        <div className="race">
          {openBook && (
            <section className="book-card" data-book="open">
              <h2>An ordinary contract</h2>
              <DebtGrid
                names={FIRMS}
                label="The debts in the ordinary contract"
                cell={(from, to) => {
                  const debt = book.debts?.[from][to];
                  return debt === undefined ? <span className="cell none">{book.busy ? '…' : 'private'}</span> : <span className="cell read" style={{ animationDelay: `${(from * 5 + to) * 22}ms` }}>{money(debt)}</span>;
                }}
              />
              <Score>
                {book.debts ? (
                  <>
                    <span className="big-number">{book.debts.flatMap((row, from) => row.filter((_, to) => to !== from)).length} read</span>
                    <span className="muted">in {((book.ms ?? 0) / 1000).toFixed(1)} seconds, by asking any node. All {invoices} invoices are among them.</span>
                  </>
                ) : (
                  <span className="muted">Its debts are in a variable marked "private". That keeps other contracts out, and nobody else.</span>
                )}
              </Score>
              <ProblemNote problem={book.problem} onRetry={() => void book.read()} />
              <p className="small muted">
                A copy for comparison, with the example from our start page in it. <AddressLink address={openBook.address}>Its code</AddressLink>
              </p>
            </section>
          )}

          <section className="book-card" data-book="sealed">
            <h2>Netroom, room {id.toString()}</h2>
            {room ? (
              <DebtGrid
                names={names}
                label={`The debts of room ${id}, encrypted`}
                cell={(from, to) => {
                  const handle = room.lines[from][to];
                  return <SealedCell handle={handle} asking={busy !== undefined && busy !== 'published'} verdict={shown?.answer.verdicts[handle]} delay={(from * room.members.length + to) * 22} />;
                }}
              />
            ) : problem ? (
              <ProblemNote problem={problem} onRetry={() => void refresh()} />
            ) : (
              <Spinner />
            )}
            <Score>
              {clear ? (
                <>
                  <span className="big-number">{readHere} read</span>
                  <span className="muted">
                    {count(shown.answer, 'refused')} refused by Zama's network in {(shown.answer.ms / 1000).toFixed(1)} seconds.
                  </span>
                </>
              ) : (
                <span className="muted">{room && !debts.length ? 'Nobody has entered a debt in this room yet.' : `Its ${debts.length || ''} debts are encrypted. A zero looks like any other amount.`}</span>
              )}
            </Score>
            <div aria-live="polite">{busy === 'anyone' ? <Asking>Asking Zama's network for all {debts.length}</Asking> : attempts.anyone && <Outcome attempt={attempts.anyone} />}</div>
            <p className="small muted">
              {room?.practice ? 'A practice room. Its firms are contracts we run; the encryption is the same as in any other room. ' : ''}
              <Link href={`/check/${id}`}>Everything a stranger can see</Link>
            </p>
          </section>
        </div>

        {room && debts.length > 0 && (
          <section className="stack">
            <h2>Now try harder</h2>
            <ul className="ways">
              <WayIn title="Bring a key" text="Maybe it only says no because nobody signed. We make a new key in your browser and sign the request with it." way="stranger" label="Ask with a stranger's key" {...breakIn} />
              <WayIn
                title="Attack from inside"
                text={
                  seat >= 0
                    ? 'You are a member of this room. Ask for everybody\'s debts with your own key. This is the attack that a real competitor at the table would try.'
                    : 'A competitor at the table is worse than a stranger. To try it you need a seat: settle a practice room, then come back here with its number.'
                }
                way="member"
                label="Ask with my own key"
                {...breakIn}
                instead={
                  seat >= 0 ? undefined : (
                    <Link href="/practice" className="button">
                      Get a seat
                    </Link>
                  )
                }
              />
              <WayIn
                title="Check that we don't cheat"
                text={
                  published(room)
                    ? 'A page can always print "refused". So send the same request for the two totals that this room made public. That one has to work.'
                    : 'The same request does open what a room makes public. This room has published nothing, so try this one in a room that has.'
                }
                way="published"
                label="Ask for the totals"
                {...breakIn}
                instead={
                  published(room) ? undefined : (
                    <Link href={`/break-in/${SHOWCASE.id}`} className="button plain">
                      Go to room {SHOWCASE.id.toString()}
                    </Link>
                  )
                }
              />
            </ul>
          </section>
        )}

        <div className="two">
          <section className="stack">
            <h2>Pick another room</h2>
            <PickRoom id={id} />
          </section>
          <section className="stack">
            <h2>What this does not show</h2>
            <ul className="list small">
              <li>Zama's network refuses because the contract never gave you access. That it keeps to this is something you trust its key holders for, together.</li>
              <li>Who is in the room, and when each firm acts, is public. Nobody has to break in for that.</li>
              {room?.practice && <li>This is a practice room. The source code of its firms tells you each of their debts to within 1,023 dollars, but not the exact amount.</li>}
              <li>
                <Link href="/privacy">Fourteen things that can still give a firm away</Link>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

const published = (room: Room) => room.stage === 'closed' && room.publishTotals;

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>{title}</h1>
        <p className="muted">{children}</p>
      </div>
    </div>
  );
}

const Score = ({ children }: { children: ReactNode }) => <div className="score">{children}</div>;

function WayIn({
  title,
  text,
  way,
  label,
  instead,
  attempts,
  busy,
  attack,
}: { title: string; text: string; way: Way; label: string; instead?: ReactNode } & Pick<ReturnType<typeof useBreakIn>, 'attempts' | 'busy' | 'attack'>) {
  const attempt = attempts[way];
  return (
    <li>
      <div className="stack">
        <h3>{title}</h3>
        <p className="muted">{text}</p>
        {instead ?? (
          <button className="button plain" disabled={Boolean(busy)} onClick={() => void attack(way)}>
            <Busy busy={busy === way} label="Asking…">
              {label}
            </Busy>
          </button>
        )}
      </div>
      <div aria-live="polite">{attempt && busy !== way && <Outcome attempt={attempt} />}</div>
    </li>
  );
}

function useOpenBook() {
  const [debts, setDebts] = useState<bigint[][]>();
  const [ms, setMs] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const read = async () => {
    if (!openBook) return;
    setBusy(true);
    setProblem(undefined);
    setDebts(undefined);
    const began = Date.now();
    try {
      setDebts(await readOpenBook(openBook.address));
      setMs(Date.now() - began);
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setBusy(false);
    }
  };
  return { debts, ms, busy, problem, read };
}

function PickRoom({ id }: { id: bigint }) {
  const [text, setText] = useState(id.toString());
  const [rooms, setRooms] = useState<bigint>();
  useEffect(() => {
    roomCount().then(setRooms, () => undefined);
  }, []);
  const wanted = /^\d{1,9}$/.test(text) ? BigInt(text) : 0n;
  const good = wanted > 0n && (rooms === undefined || wanted <= rooms);
  const open = (event: FormEvent) => {
    event.preventDefault();
    if (good) go(`/break-in/${wanted}`);
  };
  return (
    <form className="stack" onSubmit={open} style={{ maxWidth: 360 }}>
      <div className="field">
        <label htmlFor="room-number">Room number</label>
        <input id="room-number" type="text" inputMode="numeric" autoComplete="off" value={text} aria-invalid={!good} aria-describedby="room-hint" onChange={(event) => setText(event.target.value)} />
        <span className="hint" id="room-hint">
          {rooms === undefined ? 'Any room works, also one you just played.' : `1 to ${rooms}. Any room works, also one you just played.`}
        </span>
      </div>
      <button className="button plain" disabled={!good}>
        Go to that room
      </button>
    </form>
  );
}
