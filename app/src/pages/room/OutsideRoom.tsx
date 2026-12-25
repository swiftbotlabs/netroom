import type { Room } from '../../chain/netroom';
import { settle } from '../../chain/netroom';
import type { Wallet } from '../../chain/wallet';
import { shortAddress } from '../../lib/money';
import { Link } from '../../lib/router';
import { useSession } from '../../lib/session';
import { Busy, ProblemNote } from '../../ui/bits';
import { WalletButton } from '../../ui/WalletButton';
import { DebtBook } from '../DebtBook';
import { CallOff } from './CallOff';
import { NoteBox } from './NoteBox';
import { Log } from './parts';
import { People } from './People';
import { RoomFigure } from './RoomFigure';
import { RoomHead } from './RoomHead';
import { useNow } from './useNow';
import { useSteps } from './useSteps';
import { ZEROS_NOTE, count, phaseOf, type Phase } from './words';

function plainState(room: Room, phase: Phase): string {
  const size = room.members.length;
  if (phase === 'debts') return `${count(room.submitted)} of ${size} members have entered their debts.`;
  if (phase === 'payments') return `All ${size} members have entered their debts. ${count(room.funded)} of ${size} have paid in.`;
  if (phase === 'ready') return `All ${size} members have paid in. The room can be settled.`;
  if (phase === 'late') return `The deadline has passed and ${count(room.funded)} of ${size} members have paid in, so the room cannot settle any more.`;
  if (phase === 'unwound') return `The room was called off. ${count(room.funded)} of ${size} members had paid in and got that back.`;
  if (room.totals) return room.totals.settled ? 'The room has settled every debt. That is proven on chain.' : 'One payment was short, so everyone got their money back.';
  return 'The room is closed and everyone has been paid. Whether the debts settled or the payments went back is for the members only.';
}

/** The room for everybody else: the same picture, with every amount sealed. */
export function OutsideRoom({ room, wallet, refresh }: { room: Room; wallet?: Wallet; refresh: () => Promise<Room | undefined> }) {
  const { nameOf } = useSession();
  const now = useNow();
  const phase = phaseOf(room, now);
  const names = room.members.map(nameOf);
  const settled = room.totals?.settled;

  return (
    <div className="wrap work">
      <RoomHead room={room} phase={phase} settled={settled} now={now} />
      <div className="room-grid">
        <div className="room-figure stack">
          <RoomFigure room={room} names={names} settled={settled} />
        </div>
        <div className="room-trail stack wide">
          <section className="stack">
            <h2 className="quiet-h2">What anyone can see</h2>
            <p>{plainState(room, phase)}</p>
            <p className="muted">Nobody outside can see what any member owes, whom it owes, or who pays and who gets paid.</p>
          </section>
          <section className="stack">
            <h2 className="quiet-h2">Are you a member?</h2>
            {wallet ? (
              <p>
                The wallet you have open, <span className="mono small">{shortAddress(wallet.address)}</span>, is not in this room. Open the wallet whose address is in the list of members.
              </p>
            ) : (
              <>
                <p>Open your wallet to read your own lines and to take part.</p>
                <div className="actions">
                  <WalletButton label="Open your wallet" className="button" />
                </div>
              </>
            )}
            <p>
              <Link href={`/check/${room.id}`}>Check this room yourself, without a wallet</Link>
            </p>
          </section>
          {wallet && now >= room.deadline && room.stage === 'open' && <AfterDeadline room={room} wallet={wallet} ready={phase === 'ready'} refresh={refresh} />}
        </div>
        <div className="room-people stack wide">
          <People room={room} names={names} settled={settled} />
          <NoteBox room={room} />
        </div>
      </div>
      <section className="room-whole stack">
        <h2 className="quiet-h2">The whole book</h2>
        <p className="muted small">
          One line for everything a member could owe another. {ZEROS_NOTE} Each line opens only for the two members it is about.
        </p>
        <DebtBook room={room} names={names} />
      </section>
    </div>
  );
}

/** After the deadline anyone may finish the room. The money only ever goes to its members. */
function AfterDeadline({ room, wallet, ready, refresh }: { room: Room; wallet: Wallet; ready: boolean; refresh: () => Promise<unknown> }) {
  const steps = useSteps();
  if (!ready && !room.funded.some(Boolean)) return null;
  const finish = () =>
    steps.run('settle', async () => {
      await steps.gas(wallet);
      await steps.step('Settling the room in one transaction', () => settle(wallet, room.id));
      await refresh();
    });
  return (
    <section className="stack">
      <h2 className="quiet-h2">You can help</h2>
      <p>The deadline has passed, so anyone may {ready ? 'settle this room' : 'send the payments back'}. The money can only go to the members, never to you.</p>
      <div className="actions">
        {ready ? (
          <button className="button" disabled={Boolean(steps.busy)} onClick={finish}>
            <Busy busy={steps.busy === 'settle'} label="Settling…">
              Settle this room
            </Busy>
          </button>
        ) : (
          <CallOff room={room} wallet={wallet} steps={steps} refresh={refresh} className="button" />
        )}
      </div>
      <Log lines={steps.log} />
      <ProblemNote problem={steps.problem} />
    </section>
  );
}
