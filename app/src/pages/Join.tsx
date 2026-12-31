import { useEffect, useState } from 'react';
import { isAddressEqual } from 'viem';
import { deployment } from '../chain/config';
import { roomsOf } from '../chain/netroom';
import type { Wallet } from '../chain/wallet';
import { inviteFrom, NAME_LENGTH, remember, seatAt, sit, type Card, type Invite } from '../lib/invite';
import { shortAddress } from '../lib/money';
import { go, Link } from '../lib/router';
import { useSession } from '../lib/session';
import { useTable } from '../lib/useTable';
import { Busy, ProblemNote, Spinner } from '../ui/bits';
import { WalletButton } from '../ui/WalletButton';
import './room.css';
import { NotDeployed } from './room/parts';
import { loadSummary } from './room/summary';

const EVERY = 3_000;

/** Where an invite link leads: a firm takes a seat, and is brought to the room as soon as that is open. */
export default function Join({ id }: { id: string }) {
  const [invite, setInvite] = useState(() => inviteFrom(id, window.location.hash));
  useEffect(() => {
    const read = () => setInvite(inviteFrom(id, window.location.hash));
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [id]);
  if (!deployment) return <NotDeployed />;
  return invite ? <Table invite={invite} /> : <Closed text="A part of this link is missing. Copy the whole link again, up to the last character." />;
}

function Closed({ text }: { text: string }) {
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>This link does not work</h1>
        <p>{text}</p>
      </div>
      <div className="actions">
        <Link href="/practice" className="button plain">
          Try it with practice firms
        </Link>
      </div>
    </div>
  );
}

function Table({ invite }: { invite: Invite }) {
  const { wallet, ready } = useSession();
  const { cards, problem, refresh, setCards } = useTable(invite);
  if (problem?.gone) return <Closed text={problem.message} />;
  if (!cards || !ready) return <div className="wrap work">{problem ? <ProblemNote problem={{ title: problem.message }} onRetry={() => void refresh()} /> : <Spinner />}</div>;

  const host = cards.find((card) => card.host);
  if (!host) return <Closed text="Nobody who made this link sits at the table. Ask for a new one." />;
  const me = wallet && cards.find((card) => isAddressEqual(card.address, wallet.address));
  return (
    <div className="wrap work join">
      <div className="work-head">
        <h1>{me ? 'You have a seat' : `${host.name} wants to settle debts with you`}</h1>
        <p>
          {me
            ? me.host
              ? 'This is your own link. Send it to the other firms.'
              : `As soon as ${host.name} opens the room, this page takes you there. You can also close it and find the room under Rooms later.`
            : 'Each firm says what it owes the others, encrypted. Then everybody makes one payment, and every debt is settled.'}
        </p>
      </div>
      <div className="join-columns">
        <section className="stack">
          {me ? <Waiting host={host} me={me} cards={cards} wallet={wallet} invite={invite} /> : <TakeSeat invite={invite} wallet={wallet} onSeat={setCards} full={cards.length >= 10} />}
        </section>
        <section className="stack">
          <h2 className="quiet-h2">At the table</h2>
          <ol className="seats" aria-live="polite">
            {cards.map((card, i) => (
              <li key={card.address} className="arrived">
                <span className="member-n">{i + 1}</span>
                <strong>{card === me ? `${card.name} (you)` : card.name || 'No name'}</strong>
                <span className="mono small muted">{shortAddress(card.address)}</span>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}

function TakeSeat({ invite, wallet, onSeat, full }: { invite: Invite; wallet?: Wallet; onSeat: (cards: Card[]) => void; full: boolean }) {
  const { openGuest } = useSession();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  const join = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const { address } = wallet ?? openGuest();
      const [newest] = await roomsOf(address, 1n).catch(() => []);
      const cards = await sit(invite, { address, name });
      remember(invite.id, { ...seatAt(invite.id)!, after: String(newest ?? 0n) });
      onSeat(cards);
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (full) return <p className="notice">All ten seats at this table are taken.</p>;
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void join();
      }}
    >
      <div className="field">
        <label htmlFor="firm-name">Your firm</label>
        <input id="firm-name" type="text" maxLength={NAME_LENGTH} autoComplete="organization" placeholder="Harbour Fish" value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="actions">
        <button className="button" disabled={busy || !name.trim()}>
          <Busy busy={busy} label="Taking a seat…">
            Take a seat
          </Busy>
        </button>
        {!wallet && <WalletButton label="Use my own wallet" className="button plain" />}
      </div>
      <p className="small muted">
        {wallet
          ? `You join with ${shortAddress(wallet.address)}. `
          : 'No wallet needed: this browser makes a throwaway one. It is test money, on a test network. '}
        Taking a seat commits you to nothing.
      </p>
      <ProblemNote problem={problem ? { title: problem } : undefined} />
    </form>
  );
}

/** Watches the chain for the room, so that nobody has to be told its number. */
function Waiting({ host, me, cards, wallet, invite }: { host: Card; me: Card; cards: Card[]; wallet: Wallet; invite: Invite }) {
  const { saveName } = useSession();
  const names = cards.filter((card) => card !== me && card.name);

  useEffect(() => {
    if (me.host) return;
    const after = BigInt(seatAt(invite.id)?.after ?? 0);
    let stopped = false;
    const watch = async () => {
      if (stopped || document.visibilityState !== 'visible') return;
      const ids = (await roomsOf(wallet.address, 5n).catch(() => [])).filter((id) => id > after);
      const rooms = await Promise.all(ids.map((id) => loadSummary(id, []).catch(() => undefined)));
      const room = rooms.find((found) => found && found.stage === 'open' && isAddressEqual(found.opener, host.address));
      if (!room || stopped) return;
      stopped = true;
      for (const { address, name } of names) saveName(address, name);
      go(`/room/${room.id}`);
    };
    void watch();
    const timer = setInterval(() => void watch(), EVERY);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // The names are read when the room is found; a new card must not start the watch again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.host, invite.id, wallet.address, host.address, cards.length]);

  if (me.host) {
    return (
      <div className="actions">
        <Link href="/rooms" className="button">
          Back to the room you are opening
        </Link>
      </div>
    );
  }
  return (
    <p className="notice waiting-room" role="status">
      <Spinner /> Waiting for {host.name} to open the room
    </p>
  );
}
