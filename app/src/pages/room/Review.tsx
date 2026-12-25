import { useState } from 'react';
import type { Room } from '../../chain/netroom';
import type { Wallet } from '../../chain/wallet';
import { money } from '../../lib/money';
import { Amount, Busy, Sealed } from '../../ui/bits';
import { CashBox, isShort, useBalance } from './CashBox';
import { ReadNote } from './ReadNote';
import type { MyBook } from './useMyBook';
import type { Steps } from './useSteps';
import { missingNames, timeLeft } from './words';

interface Props {
  room: Room;
  seat: number;
  names: string[];
  wallet: Wallet;
  book: MyBook;
  steps: Steps;
  now: number;
  onPay: () => void;
}

/** Step 2: read what the others entered about you, agree, and pay in. */
export function Review(props: Props) {
  const { room, seat, names, wallet, book, now } = props;
  const complete = room.submitted.every(Boolean);
  const left = timeLeft(room.deadline, now);

  if (room.funded[seat]) {
    return (
      <>
        <Lines {...props} />
        <ReadNote book={book} wallet={wallet} />
        {book.ok === false ? (
          <TopUp {...props} />
        ) : (
          <div className="notice wait">
            <strong>Your payment is in. Waiting for {missingNames(room.funded, names)} to pay in.</strong>
            <span className="muted">You can close this page and come back: {left}.</span>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <p>
        Each member enters what it owes you. You can read those lines, because they are about you.
        {complete && ' Paying in means you agree.'}
      </p>
      <Lines {...props} />
      <ReadNote book={book} wallet={wallet} what={complete ? 'my lines and my balance' : 'my lines'} relayerNote="You can still go on. Paying in and settling do not need anything to be decrypted." />
      {book.changed.length > 0 && <LookAgain names={names} book={book} />}
      {complete ? (
        <Pay {...props} />
      ) : (
        <div className="notice wait">
          <strong>Waiting for {missingNames(room.submitted, names)} to enter debts.</strong>
          <span className="muted">You can close this page and come back: {left}.</span>
        </div>
      )}
    </>
  );
}

function Lines({ room, seat, names, book }: Props) {
  const net = room.submitted.every(Boolean) ? book.net : undefined;
  return (
    <div>
      {names.map((name, i) =>
        i === seat ? null : (
          <div className="sum-line" key={i}>
            <span>{name} owes you</span>
            {book.claims[i] !== undefined ? <Amount value={book.claims[i]!} fresh /> : <Sealed handle={room.lines[i][seat]} title="Encrypted for you. Not read yet." />}
          </div>
        ),
      )}
      <div className="sum-line">
        <span>You owe</span>
        {book.owes !== undefined ? <Amount value={book.owes} /> : <Sealed title="Encrypted for you. Not read yet." />}
      </div>
      {room.submitted.every(Boolean) && (
        <div className="sum-line total">
          <span>{net === undefined ? 'Your one payment' : net >= 0n ? 'You will receive' : 'You will pay'}</span>
          {net !== undefined ? <Amount value={net < 0n ? -net : net} tone={net >= 0n ? 'in' : 'out'} fresh /> : <Sealed title="Encrypted for you. Not read yet." />}
        </div>
      )}
    </div>
  );
}

/** Shown when a line about you was replaced after you had seen it. */
function LookAgain({ names, book }: { names: string[]; book: MyBook }) {
  const read = book.changed.every(({ after }) => after !== undefined);
  return (
    <div className="notice wait" role="alert">
      {book.changed.map(({ seat, before, after }) => (
        <div key={seat}>
          <strong>{names[seat]} changed its debts after you looked.</strong>
          <p className="look-again">{changeWords(names[seat], before, after)}</p>
        </div>
      ))}
      <span>
        <button className="button compact" disabled={!read && !book.reader.problem} onClick={book.accept}>
          {read ? 'I have checked the new amounts' : 'Go on without reading them'}
        </button>
      </span>
    </div>
  );
}

function changeWords(name: string, before?: bigint, after?: bigint): string {
  if (after === undefined) return 'Read the new amount before you pay in.';
  if (before === undefined) return `${name} now says it owes you ${money(after)}.`;
  if (before === after) return `What it owes you is still ${money(after)}. If anything else changed, it is about other members and you cannot see it.`;
  return `It said it owes you ${money(before)}. Now it says ${money(after)}.`;
}

function Pay({ room, wallet, book, steps, onPay }: Props) {
  const [unread, setUnread] = useState(false);
  const { busy } = steps;
  const known = book.net !== undefined;
  const blind = !known && Boolean(book.reader.problem);
  const balance = useBalance(wallet, book.silent, room);
  const short = isShort(balance, book.due);
  return (
    <>
      {(room.previous || room.publishTotals) && (
        <div className="notice">
          {room.previous && (
            <span>
              This room goes on from room {String(room.previous)}, now with {room.members.length} members. Check the list of members before you agree.
            </span>
          )}
          {room.publishTotals && (
            <span>
              When it settles, this room makes two totals public: what these {room.members.length} members owed each other in all, and what they had to pay in. If all but two of them put
              their numbers together, they can work out what those two owe each other.
            </span>
          )}
        </div>
      )}
      <CashBox wallet={wallet} balance={balance} due={book.due} steps={steps} />
      {blind && (
        <label className="check">
          <input type="checkbox" checked={unread} onChange={(event) => setUnread(event.target.checked)} />
          <span>I agree to the debts as they are, although I could not read all of them.</span>
        </label>
      )}
      <div className="actions">
        <button className={`button${short ? ' plain' : ''}`} disabled={Boolean(busy) || book.changed.length > 0 || !(known || (blind && unread))} onClick={onPay}>
          <Busy busy={busy === 'pay'} label="Paying in…">
            {short ? 'Pay in anyway' : 'Agree and pay in'}
          </Busy>
        </button>
        {!busy && book.changed.length > 0 && <span className="small muted">Check what changed first.</span>}
        {!busy && !known && !blind && !book.changed.length && <span className="small muted">Read your lines first.</span>}
      </div>
      <p className="small muted">
        Everyone makes this payment, also the members that are owed money: they pay in an encrypted zero. That hides who pays and who gets paid.
        {wallet.kind === 'browser' && ' Your wallet may ask twice: once to let Netroom collect for one hour, once to pay in.'}
      </p>
    </>
  );
}

/** Your payment did not cover your net debt. The token takes all of it or nothing. */
export function TopUp({ room, wallet, book, steps, onPay }: Pick<Props, 'room' | 'wallet' | 'book' | 'steps' | 'onPay'>) {
  const { busy } = steps;
  const balance = useBalance(wallet, book.silent, room);
  return (
    <>
      <div className="notice bad" role="alert">
        <strong>Your payment did not go through.</strong>
        <span>
          Your balance was smaller than what you have to pay in, so nothing was taken. So far only you can see that. Get more cUSDC and pay in again, or the room cannot settle. Everyone
          can see a second payment, but not its amount.
        </span>
      </div>
      <CashBox wallet={wallet} balance={balance} due={book.due} again steps={steps} />
      <div className="actions">
        <button className="button" disabled={Boolean(busy) || isShort(balance, book.due)} onClick={onPay}>
          <Busy busy={busy === 'pay'} label="Paying in…">
            Pay in again
          </Busy>
        </button>
      </div>
    </>
  );
}
