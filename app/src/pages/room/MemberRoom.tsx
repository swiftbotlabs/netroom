import { useEffect, useRef, useState } from 'react';
import { encryptAmounts, publishTotals } from '../../chain/fhe';
import { fund, letNetroomCollect, mayCollect, practiceFirmsPay, recordTotals, sealedTotals, settle, submitRow, type Room } from '../../chain/netroom';
import type { Wallet } from '../../chain/wallet';
import { useSession } from '../../lib/session';
import { Amount, Busy, ProblemNote, Segments } from '../../ui/bits';
import { DebtBook } from '../DebtBook';
import { CallOff } from './CallOff';
import { EnterDebts } from './EnterDebts';
import { NoteBox } from './NoteBox';
import { Outcome } from './Outcome';
import { Log, Step } from './parts';
import { People } from './People';
import { Review, TopUp } from './Review';
import { RoomFigure } from './RoomFigure';
import { RoomHead } from './RoomHead';
import { useMyBook } from './useMyBook';
import { useNow } from './useNow';
import { useStandIns } from './useStandIns';
import { useSteps } from './useSteps';
import { ZEROS_NOTE, missingNames, phaseOf } from './words';

interface Props {
  room: Room;
  seat: number;
  wallet: Wallet;
  refresh: () => Promise<Room | undefined>;
}

export function MemberRoom({ room, seat, wallet, refresh }: Props) {
  const { nameOf } = useSession();
  const now = useNow();
  const book = useMyBook(room, seat, wallet);
  const steps = useSteps();
  const { step, run, gas, busy } = steps;
  const playing = useStandIns(room, seat, wallet, Boolean(busy), refresh);
  const [lens, setLens] = useState<'you' | 'outside'>('you');
  const [changing, setChanging] = useState(false);

  const names = room.members.map(nameOf);
  const phase = phaseOf(room, now);
  const live = phase === 'debts' || phase === 'payments' || phase === 'ready';
  const mayChange = live && room.submitted[seat] && !room.carried[seat] && !room.funded.some(Boolean);
  const current = room.stage !== 'open' ? 3 : !room.submitted[seat] ? 0 : phase === 'ready' ? 2 : 1;
  const stateOf = (i: number) => (i < current ? 'done' : i === current ? 'now' : 'later');

  // ---- what this member can do ---------------------------------------------------------------

  const enter = (amounts: bigint[]) =>
    run('enter', async () => {
      await gas(wallet);
      const { handles, proof } = await step('Encrypting your amounts in this browser', () => encryptAmounts(wallet, amounts));
      await step('Sending them to the room', () => submitRow(wallet, room.id, handles, proof));
      await refresh();
      setChanging(false);
    });

  const pay = () =>
    run('pay', async () => {
      await gas(wallet);
      if (!(await mayCollect(wallet.address))) await step('Letting Netroom collect from your balance for one hour', () => letNetroomCollect(wallet));
      await step('Paying in your net amount, encrypted', () => fund(wallet, room.id, room.version));
      if (room.practice) await step('The practice firms check their side and pay in', () => practiceFirmsPay(wallet, room.id));
      await refresh();
    }).then(() => void refresh()); // Also after a refusal, because then somebody else has moved.

  const publish = async (roomId: bigint, settleBlock: bigint) => {
    // Read the sealed totals only from a node that already has the settle block, re-reading on every attempt, so we
    // never ask Zama with the pre-settle gross/net a behind node returns (settle overwrites those handles).
    const { values, proof } = await step("Reading the two totals from Zama's network, with proof. This can take a minute", () => publishTotals(() => sealedTotals(roomId, settleBlock)));
    await step('Storing the proven totals on chain', () => recordTotals(wallet, roomId, Boolean(values[0]), values[1] as bigint, values[2] as bigint, proof));
    await refresh();
  };

  const close = () =>
    run('settle', async () => {
      await gas(wallet);
      const receipt = await step('Settling the room in one transaction', () => settle(wallet, room.id));
      const closed = await refresh();
      if (closed?.publishTotals && !closed.totals) await publish(room.id, receipt.blockNumber);
    });

  // Keep asking for the totals in the background, slowly, while the room is closed and they are not stored yet. A
  // member whose relayer was slow (or who closed the tab mid-wait) then gets the totals without a reload or a click.
  // Quiet: it does not touch the step log or the busy lock, and each try is a single bounded relayer request, so one
  // silent request cannot stall it. It stops the moment the totals are recorded on chain.
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const BG_EVERY = 20_000;     // how often the background asks again
  const BG_PATIENCE = 30_000;  // one bounded relayer request per try
  useEffect(() => {
    if (!(room.stage === 'closed' && room.publishTotals && !room.totals)) return;
    const settleBlock = BigInt(room.closedBlock);
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!stop && !busyRef.current) {
        try {
          // sealedTotals reads the handles only from a node past the settle block, so this never asks Zama with stale ones.
          const { values, proof } = await publishTotals(() => sealedTotals(room.id, settleBlock), BG_PATIENCE);
          if (!stop) {
            await recordTotals(wallet, room.id, Boolean(values[0]), values[1] as bigint, values[2] as bigint, proof);
            await refresh();
            return; // the next render has room.totals, so this effect's condition is false and it won't reschedule
          }
        } catch { /* node not caught up yet, or someone else recorded them first — ask again later */ }
      }
      if (!stop) timer = setTimeout(tick, BG_EVERY);
    };
    timer = setTimeout(tick, BG_EVERY);
    return () => { stop = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.stage, room.publishTotals, room.totals, room.id, room.closedBlock]);

  // ---- the page ------------------------------------------------------------------------------

  const seen = lens === 'you' ? book : undefined;
  return (
    <div className="wrap work">
      <RoomHead room={room} phase={phase} settled={book.settled} now={now} />
      <div className="room-grid">
        <div className="room-figure stack">
          <RoomFigure room={room} names={names} seat={seat} book={seen} settled={book.settled} />
          <Segments
            label="Whose eyes"
            value={lens}
            onChange={setLens}
            options={[
              { value: 'you', label: 'What you see' },
              { value: 'outside', label: 'What an outsider sees' },
            ]}
          />
        </div>

        <div className="room-trail stack">
          {phase === 'unwound' ? (
            <Outcome room={room} seat={seat} names={names} wallet={wallet} book={book} steps={steps} onPublish={() => undefined} />
          ) : (
            <>
              {phase === 'late' && <TimeIsUp room={room} names={names} wallet={wallet} steps={steps} refresh={refresh} />}
              <ol className="trail">
                <Step title="Enter what you owe" state={stateOf(0)} n={1}>
                  {current === 0 && live && <EnterDebts room={room} seat={seat} names={names} busy={busy} onSubmit={enter} />}
                  {current > 0 && changing && mayChange && (
                    <EnterDebts room={room} seat={seat} names={names} before={book.debts} busy={busy} onSubmit={enter} onCancel={() => setChanging(false)} />
                  )}
                  {current > 0 && !(changing && mayChange) && (
                    <div className="small muted">
                      {book.owes === undefined ? (
                        'Your debts are in the room, encrypted.'
                      ) : (
                        <>
                          You owe <Amount value={book.owes} /> in total. Each line can be read by you and the member it is about, and by nobody else unless one of you lets them.
                        </>
                      )}
                      {mayChange && (
                        <div>
                          <button className="link-button" disabled={Boolean(busy)} onClick={() => setChanging(true)}>
                            Change what I owe
                          </button>{' '}
                          This is possible until the first member pays in.
                        </div>
                      )}
                      {live && room.carried[seat] && (
                        <div>
                          These debts were carried over from room {String(room.previous)} and stay as they are. That way nobody can try out different amounts on you. To change one, open
                          a new room.
                        </div>
                      )}
                    </div>
                  )}
                </Step>

                <Step title="Check, agree and pay in" state={stateOf(1)} n={2}>
                  {current === 1 && live && <Review room={room} seat={seat} names={names} wallet={wallet} book={book} steps={steps} now={now} onPay={pay} />}
                  {current > 1 && <p className="small muted">All {room.members.length} members have paid in, all encrypted.</p>}
                </Step>

                <Step title="Settle" state={stateOf(2)} n={3}>
                  {current === 2 && <Settle room={room} seat={seat} names={names} wallet={wallet} book={book} steps={steps} onPay={pay} onSettle={close} late={now >= room.deadline} />}
                  {current > 2 && (
                    <p className="small muted">
                      One transaction {book.settled === false ? `gave all ${room.members.length} members their money back` : `paid out to all ${room.members.length} members`}.
                    </p>
                  )}
                </Step>

                <Step title="Done" state={stateOf(3)} n={4}>
                  {current === 3 && <Outcome room={room} seat={seat} names={names} wallet={wallet} book={book} steps={steps} onPublish={() => void run('publish', () => publish(room.id, BigInt(room.closedBlock)))} />}
                </Step>
              </ol>
            </>
          )}
          {playing && (
            <p className="small muted" role="status">
              {playing}
            </p>
          )}
          <Log lines={steps.log} />
          <ProblemNote problem={steps.problem} />
          {steps.problem?.relayer && room.stage === 'closed' && !room.totals && <p className="small muted">The room is closed and paid out. Only the public totals are still waiting — the page keeps asking and shows them as soon as Zama's relayer answers. You can leave this open or come back later.</p>}
          {live && phase !== 'ready' && (
            <div className="way-out small muted">
              <p>
                {room.funded.some(Boolean)
                  ? 'Taking too long? Until the last member has paid in, any member can end the room and send every payment back.'
                  : 'Opened by mistake, or somebody will not take part? Any member can call the room off.'}
              </p>
              <CallOff room={room} wallet={wallet} steps={steps} refresh={refresh} />
            </div>
          )}
        </div>

        <div className="room-people stack wide">
          <People room={room} names={names} seat={seat} settled={book.settled} shortSeats={book.shortSeats} />
          <NoteBox room={room} />
        </div>
      </div>

      <section className="room-whole stack">
        <h2 className="quiet-h2">The whole book</h2>
        <p className="muted small">
          {lens === 'you' ? 'You can read your own row and your own column. Everything between other members stays sealed for you.' : `Every amount is sealed. ${ZEROS_NOTE}`}
        </p>
        <DebtBook room={room} names={names} open={seen && { seat, clear: seen.reader.clear }} />
      </section>
    </div>
  );
}

function Settle(props: Omit<Parameters<typeof Review>[0], 'now'> & { onSettle: () => void; late: boolean }) {
  const { room, wallet, book, steps, onSettle, late } = props;
  const { busy } = steps;
  const youShort = book.ok === false;
  const button = (label: string, className = 'button') => (
    <button className={className} disabled={Boolean(busy)} onClick={onSettle}>
      <Busy busy={busy === 'settle'} label="Settling…">
        {label}
      </Busy>
    </button>
  );

  if (youShort && !late) {
    return (
      <>
        <TopUp room={room} wallet={wallet} book={book} steps={steps} onPay={props.onPay} />
        <p className="small muted">You can also end it here. If anyone is still short, settling gives everyone their money back.</p>
        <div className="actions">{button('Settle anyway', 'button plain compact')}</div>
      </>
    );
  }
  if (book.allPaid === false) {
    return (
      <>
        <div className="notice bad" role="alert">
          <strong>{youShort ? 'Your payment is short.' : 'Somebody is short.'}</strong>
          <span>
            {late
              ? 'A payment did not cover what had to be paid in, and after the deadline nobody can pay in again.'
              : 'A payment did not cover what had to be paid in. That member can see it and can still pay in again. Nobody else can see who it is.'}{' '}
            If the room is settled now, everyone gets their money back{youShort ? '.' : ', and you will see who was short.'}
          </span>
        </div>
        <div className="actions">{button(late ? "Get everyone's money back" : 'Settle anyway')}</div>
      </>
    );
  }
  return (
    <>
      <p>
        The contract has checked, still encrypted, whether every payment covers its member's net debt. If so, everyone is paid at once. If one is short, everyone gets their money
        back. Any member can press this.
      </p>
      <div className="actions">{button('Settle everything')}</div>
      {room.publishTotals && <p className="small muted">A second transaction then stores the two public totals.</p>}
    </>
  );
}

function TimeIsUp({ room, names, wallet, steps, refresh }: { room: Room; names: string[]; wallet: Wallet; steps: ReturnType<typeof useSteps>; refresh: () => Promise<unknown> }) {
  const missing = missingNames(room.funded, names);
  const paid = room.funded.some(Boolean);
  return (
    <div className="notice bad" role="status">
      <strong>Time is up, and {paid ? `${missing} did not pay in` : 'nobody paid in'}.</strong>
      <span>
        {paid
          ? 'This room cannot settle any more. The payments do not go back by themselves: somebody has to press the button, and anyone can.'
          : 'This room cannot settle any more. No money is in it. Call it off to start again with the debts that are already entered.'}
      </span>
      <span>
        <CallOff room={room} wallet={wallet} steps={steps} refresh={refresh} className="button compact" />
      </span>
    </div>
  );
}
