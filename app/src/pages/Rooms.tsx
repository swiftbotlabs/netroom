import { useCallback, useEffect, useMemo, useState } from 'react';
import { isAddressEqual, type Hex } from 'viem';
import { deployment } from '../chain/config';
import { explain, type Problem } from '../chain/errors';
import { isEmpty } from '../chain/netroom';
import type { Wallet } from '../chain/wallet';
import { Link } from '../lib/router';
import { useSession } from '../lib/session';
import { asFlag, useReader } from '../lib/useRoom';
import { ProblemNote, Spinner } from '../ui/bits';
import { WalletButton } from '../ui/WalletButton';
import './room.css';
import { HeldPayout } from './room/HeldPayout';
import { OpenForm } from './room/OpenForm';
import { CopyButton, NotDeployed, StatePill } from './room/parts';
import { myRooms, type Summary } from './room/summary';
import { useNow } from './room/useNow';
import { listNames, nextFor, phaseOf, stateWords, timeLeft } from './room/words';

const PAGE = 8;
const REFRESH = 12_000;

export default function Rooms() {
  const { wallet, ready } = useSession();
  if (!deployment) return <NotDeployed />;
  if (!ready) {
    return (
      <div className="wrap work">
        <Spinner />
      </div>
    );
  }
  return wallet ? <MyRooms key={wallet.address} wallet={wallet} /> : <NoWallet />;
}

function NoWallet() {
  const { openGuest } = useSession();
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>Rooms</h1>
        <p className="muted" style={{ fontSize: 19 }}>
          A room is a group of 3 to 10 firms that owe each other money. Each firm enters what it owes the others, encrypted, and the room settles all of it with one payment per
          firm.
        </p>
      </div>
      <div className="stack">
        <div className="actions">
          <button className="button" onClick={() => openGuest()}>
            Open a room
          </button>
          <WalletButton label="Use my own wallet" className="button plain" />
        </div>
        <p className="small muted" style={{ maxWidth: 620 }}>
          Send the others a link and they can join from a phone. No wallet needed: this browser makes a throwaway one with test money. To see a room first,{' '}
          <Link href="/practice">settle one with practice firms</Link>.
        </p>
      </div>
    </div>
  );
}

function MyRooms({ wallet }: { wallet: Wallet }) {
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>Your rooms</h1>
        <p className="muted">Another firm can add you with a link, or with your address:</p>
        <p className="own-address">
          <span className="mono small" data-testid="own-address">
            {wallet.address}
          </span>
          <CopyButton text={wallet.address} label="Copy my address" />
        </p>
      </div>
      <div className="stack wide">
        <HeldPayout wallet={wallet} />
        <div className="rooms-columns">
          <RoomList wallet={wallet} />
          <section className="stack">
            <h2 className="quiet-h2">Open a room</h2>
            <OpenForm wallet={wallet} />
          </section>
        </div>
      </div>
    </div>
  );
}

function RoomList({ wallet }: { wallet: Wallet }) {
  const [rooms, setRooms] = useState<Summary[]>();
  const [more, setMore] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [max, setMax] = useState(PAGE);
  const { clear, read, busy, problem: readProblem } = useReader(wallet);

  const refresh = useCallback(async () => {
    try {
      const found = await myRooms(wallet.address, max);
      setRooms(found.rooms);
      setMore(found.more);
      setProblem(undefined);
    } catch (error) {
      setProblem(explain(error));
    }
  }, [wallet.address, max]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => document.visibilityState === 'visible' && void refresh(), REFRESH);
    return () => clearInterval(timer);
  }, [refresh]);

  // Whether a closed room settled is encrypted for its members, unless the room published it.
  const unread = useMemo(
    () => (rooms ?? []).filter((r) => r.stage === 'closed' && !r.totals && !isEmpty(r.settledOk) && clear[r.settledOk] === undefined).map((r) => r.settledOk),
    [rooms, clear],
  );
  const unreadKey = unread.join();
  useEffect(() => {
    if (wallet.kind === 'guest' && unreadKey && !busy && !readProblem) void read(unreadKey.split(',') as Hex[]);
  }, [wallet.kind, unreadKey, busy, readProblem, read]);

  return (
    <section className="stack">
      <h2 className="quiet-h2">Rooms you are in</h2>
      {!rooms && !problem && <Spinner />}
      {rooms?.length === 0 && (
        <p className="muted">
          None yet. Open one here, or send your address to the firm that opens it. To see how it works first, <Link href="/practice">settle a practice room</Link>.
        </p>
      )}
      {rooms && rooms.length > 0 && <p className="tiny muted">Anyone can list any address. Rooms where you have done something come first; ignore a room you don't know.</p>}
      {rooms && rooms.length > 0 && (
        <ul className="list room-list">
          {rooms.map((room) => (
            <RoomItem key={room.id} room={room} wallet={wallet} settled={room.totals?.settled ?? asFlag(clear, room.settledOk)} />
          ))}
        </ul>
      )}
      {wallet.kind === 'browser' && unread.length > 0 && (
        <p>
          <button className="button plain compact" disabled={busy} onClick={() => void read(unread)}>
            Read how the closed rooms ended (one signature, no fee)
          </button>
        </p>
      )}
      {more && (
        <p>
          <button className="link-button small" onClick={() => setMax(max + PAGE)}>
            Show more rooms
          </button>
        </p>
      )}
      <ProblemNote problem={problem} onRetry={() => void refresh()} />
      <ProblemNote problem={readProblem} onRetry={() => void read(unread)} />
    </section>
  );
}

function RoomItem({ room, wallet, settled }: { room: Summary; wallet: Wallet; settled?: boolean }) {
  const { nameOf } = useSession();
  const now = useNow(20_000);
  const phase = phaseOf(room, now);
  const seat = room.members.findIndex((member) => isAddressEqual(member, wallet.address));
  const next = nextFor(room, seat, phase, settled);
  const others = room.members.filter((_, i) => i !== seat).map(nameOf);
  const shown = others.length > 4 ? [...others.slice(0, 3), `${others.length - 3} more`] : others;
  return (
    <li>
      <Link href={`/room/${room.id}`} className="room-item">
        <span className="room-item-head">
          <strong>Room {String(room.id)}</strong>
          <StatePill words={stateWords(room, phase, settled)} />
          {room.practice && <span className="pill">practice</span>}
          {room.stage === 'open' && phase !== 'late' && <span className="tiny muted">{timeLeft(room.deadline, now)}</span>}
        </span>
        <span className="small muted">You, {listNames(shown)}</span>
        <span className="small">
          {next.act && <span className="turn">Your turn</span>}
          {next.text}
        </span>
      </Link>
    </li>
  );
}
