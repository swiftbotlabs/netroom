import type { Room } from '../../chain/netroom';
import { Link } from '../../lib/router';
import { CopyButton, StatePill } from './parts';
import { stateWords, timeLeft, when, type Phase } from './words';

/** What everybody can see at a glance: which room, how far it is, and what the deadline does. */
export function RoomHead({ room, phase, settled, now }: { room: Room; phase: Phase; settled?: boolean; now: number }) {
  const running = phase === 'debts' || phase === 'payments';
  return (
    <div className="work-head room-head">
      <p className="room-pills">
        <StatePill words={stateWords(room, phase, settled)} />
        {room.practice && <span className="pill">practice</span>}
        {running && <span className="small muted">{timeLeft(room.deadline, now)}</span>}
      </p>
      <h1>Room {String(room.id)}</h1>
      {running && (
        <p className="muted">
          Everyone has to enter debts and pay in before {when(room.deadline)}. If somebody has not, the room cannot settle and anyone can send all payments back.
        </p>
      )}
      {room.practice && (
        <p className="muted">
          This is a practice room. The firms in it are contracts we run for tests, and the money is test money. <Link href="/practice">Go to the practice page</Link>
        </p>
      )}
      {room.previous && (
        <p className="muted small">
          Carried on from <Link href={`/room/${room.previous}`}>room {String(room.previous)}</Link>.
        </p>
      )}
      <div className="share">
        <CopyButton text={`${window.location.origin}/room/${room.id}`} label="Copy the link to this room" />
        <span className="small muted">Anyone with the link can see who is in the room and who has acted. To outsiders every amount stays sealed.</span>
      </div>
    </div>
  );
}
