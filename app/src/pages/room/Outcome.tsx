import type { ReactNode } from 'react';
import { isAddressEqual } from 'viem';
import { isEmpty, type Room } from '../../chain/netroom';
import type { Wallet } from '../../chain/wallet';
import { money, percent } from '../../lib/money';
import { Link } from '../../lib/router';
import { useRoom } from '../../lib/useRoom';
import { Spinner } from '../../ui/bits';
import { HeldPayout } from './HeldPayout';
import { ReadNote } from './ReadNote';
import { StartAgain } from './StartAgain';
import { Statement } from './Statement';
import type { MyBook } from './useMyBook';
import type { Steps } from './useSteps';
import { listNames } from './words';

interface Props {
  room: Room;
  seat: number;
  names: string[];
  wallet: Wallet;
  book: MyBook;
  steps: Steps;
  onPublish: () => void;
}

/** The token refused the payout, so the contract keeps it for this member. */
const undelivered = ({ room, seat }: Props) => room.funded[seat] && isEmpty(room.seats[seat].paidOut);

/** How the room ended, as this member sees it. */
export function Outcome(props: Props) {
  const { room, book, wallet } = props;
  return (
    <div className="stack wide">
      {room.stage === 'unwound' ? <CalledOff {...props} /> : book.settled === undefined ? <NotRead {...props} /> : book.settled ? <Settled {...props} /> : <Refunded {...props} />}
      {undelivered(props) && <HeldPayout wallet={wallet} />}
      {book.settled !== undefined && <ReadNote book={book} wallet={wallet} />}
    </div>
  );
}

const CheckLink = ({ room }: { room: Room }) => (
  <div className="actions">
    <Link className="button plain" href={`/check/${room.id}`}>
      Check it as a stranger
    </Link>
  </div>
);

function MyMoney({ children, amount }: { children: ReactNode; amount?: bigint }) {
  return amount === undefined ? null : (
    <p>
      {children} <span className="amount">{money(amount < 0n ? -amount : amount)}</span>.
    </p>
  );
}

const GotBack = ({ amount }: { amount?: bigint }) =>
  amount === 0n ? <p>Your own payment was zero, so nothing had to come back to you.</p> : <MyMoney amount={amount}>You got back</MyMoney>;

function Settled(props: Props) {
  const { room, book, seat, names } = props;
  const { net } = book;
  return (
    <>
      <div className="result">
        <h2>Every debt in the room is settled</h2>
        {net === 0n && <p>You came out even. Nothing left your balance and nothing was added.</p>}
        {net !== undefined && net !== 0n && <MyMoney amount={net}>{net < 0n ? 'You paid' : undelivered(props) ? 'You are due' : 'You received'}</MyMoney>}
        <Totals {...props} />
      </div>
      <Statement room={room} seat={seat} names={names} book={book} />
      <CheckLink room={room} />
    </>
  );
}

function Totals({ room, steps, onPublish }: Props) {
  if (!room.publishTotals) return <p className="muted small">This room does not publish its totals, so the contract did not even add them up.</p>;
  if (!room.totals && steps.busy) {
    return (
      <p className="muted small" role="status">
        <Spinner /> Zama's network is opening the two totals that this room makes public. That takes about 20 seconds.
      </p>
    );
  }
  if (!room.totals) {
    return (
      <>
        <p className="muted small">This room publishes two totals: what was owed and what had to be paid in. They have not been stored yet. Any member can do it.</p>
        <span>
          <button className="button on-ink" onClick={onPublish}>
            Publish the two totals
          </button>
        </span>
      </>
    );
  }
  const { gross, net } = room.totals;
  return (
    <p className="muted">
      Published for everyone: <span className="mono">{money(gross)}</span> of debt, settled with <span className="mono">{money(net)}</span>. That is {percent(gross - net, gross)}%
      less money moved. No single amount is public.
    </p>
  );
}

function Refunded(props: Props) {
  const { room, names, seat, book } = props;
  const who = book.shortSeats.map((i) => names[i]);
  const youShort = book.shortSeats.includes(seat);
  return (
    <>
      <div className="result">
        <h2>{who.length ? `${listNames(who)} ${who.length > 1 || youShort ? 'were' : 'was'} short, so everyone got their money back` : 'One payment was short, so everyone got their money back'}</h2>
        <p className="muted">
          All or nothing: nobody paid without being paid. Members that were not short themselves can see who was, but not by how much.
          {room.publishTotals ? ' Outsiders can learn that the room did not settle, but not who was short.' : ' Outsiders only see that the room is closed.'}
        </p>
        <GotBack amount={book.paidOut} />
      </div>
      <Next {...props} heldUp={book.shortSeats} />
      <CheckLink room={room} />
    </>
  );
}

function CalledOff(props: Props) {
  const { room, names, seat, book } = props;
  const heldUp = room.funded.flatMap((paid, i) => (paid ? [] : [i]));
  const nobody = heldUp.length === room.members.length;
  return (
    <>
      <div className="result">
        <h2>{nobody ? 'This room was called off' : 'This room was called off and everyone got their money back'}</h2>
        <p className="muted">
          {nobody ? 'Nobody had paid in, so no money moved.' : `${listNames(heldUp.map((i) => names[i]))} had not paid in.`} No debt was settled.
        </p>
        {room.funded[seat] && <GotBack amount={book.paidOut} />}
      </div>
      <Next {...props} heldUp={nobody ? [] : heldUp} />
    </>
  );
}

/** Closed, but this browser has not read whether it settled. */
function NotRead(props: Props) {
  const { room, book, wallet } = props;
  return (
    <>
      <div className="result">
        <h2>The room is closed</h2>
        <p className="muted">
          Either every debt is settled, or one payment was short and everyone got their money back. Which of the two is encrypted for the members, so read it to find out.
        </p>
      </div>
      <ReadNote book={book} wallet={wallet} relayerNote="Whatever happened, the money has already been paid out. Your cUSDC balance is right." />
      {book.reader.problem && !room.next && (
        <details>
          <summary>Start again without knowing how it ended</summary>
          <div className="stack">
            <p className="small muted">This is safe. If the room did settle, all debts in the new one are zero, so nothing can be paid twice.</p>
            <Next {...props} heldUp={[]} />
          </div>
        </details>
      )}
      <CheckLink room={room} />
    </>
  );
}

function Next({ room, names, seat, wallet, steps, heldUp }: Props & { heldUp: number[] }) {
  const { room: next } = useRoom(room.next);
  const replaceable = next?.stage === 'open' && !next.funded.every(Boolean) && next.members.some((member) => isAddressEqual(member, wallet.address));
  if (room.stage === 'unwound' && room.previous) {
    return (
      <div className="stack">
        <p>This room was itself a second try. You can start again from the room before it, with the same encrypted debts.</p>
        <div className="actions">
          <Link className="button" href={`/room/${room.previous}`}>
            Go to room {String(room.previous)}
          </Link>
        </div>
      </div>
    );
  }
  const again = <StartAgain room={room} names={names} seat={seat} wallet={wallet} steps={steps} heldUp={heldUp} />;
  if (!room.next) return again;
  return (
    <div className="stack">
      <p>This room was started again. The debts of the members who stayed are in the new room, still encrypted.</p>
      <div className="actions">
        <Link className="button" href={`/room/${room.next}`}>
          Go to room {String(room.next)}
        </Link>
      </div>
      {replaceable && <details>
        <summary>Start again with other members instead</summary>
        <div className="stack">
          <p className="small muted">
            Room {String(room.next)} is still waiting for payments. It is called off in the same step, and whoever paid in gets the money back.
          </p>
          {again}
        </div>
      </details>}
    </div>
  );
}
