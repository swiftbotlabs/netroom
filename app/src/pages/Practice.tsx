import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isAddressEqual, type Address, type Hex } from 'viem';
import { deployment, UNIT } from '../chain/config';
import { explain, type Problem } from '../chain/errors';
import { DBG, encryptAmounts, publishTotals, warmUp } from '../chain/fhe';
import { ensureGas } from '../chain/gas';
import {
  fund,
  letNetroomCollect,
  mayCollect,
  practiceFirms,
  practiceFirmsPay,
  recordTotals,
  rerun,
  sealedTotals,
  settle,
  shortSeats,
  startPractice,
  submitRow,
  type Room,
} from '../chain/netroom';
import type { Wallet } from '../chain/wallet';
import { money, parseMoney, percent } from '../lib/money';
import { go, Link } from '../lib/router';
import { useSession } from '../lib/session';
import { asAmount, asFlag, readableBy, useReader, useRoom } from '../lib/useRoom';
import { Amount, Busy, ProblemNote, Sealed, Segments, Spinner, TxLink } from '../ui/bits';
import { Table } from '../ui/Table';

const SAVED = 'netroom.practice.room';
const SEAT = 0; // The visitor always sits in seat 0 of a practice room.
const SUGGESTED = ['3,900', '0', '900', '0'];
/** What the desk gives a visitor. Whoever owes no more than this can always pay in. */
const GIFT = 5_000n * UNIT;


interface LogLine {
  text: string;
  hash?: string;
  state: 'now' | 'done' | 'wait';
}

function savedRoom(address: Address | undefined): bigint | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED) ?? 'null') as { netroom: string; address: string; id: string } | null;
    if (saved && saved.netroom === deployment?.netroom && saved.address === address) return BigInt(saved.id);
  } catch {
    /* start fresh */
  }
  return undefined;
}

function saveRoom(address: Address, id: bigint | undefined) {
  try {
    if (id === undefined) localStorage.removeItem(SAVED);
    else localStorage.setItem(SAVED, JSON.stringify({ netroom: deployment?.netroom, address, id: id.toString() }));
  } catch {
    /* the run lasts as long as the page */
  }
}

export default function Practice() {
  const session = useSession();
  const { wallet, nameOf } = session;
  const [id, setId] = useState<bigint>();
  const { room, refresh, problem: roomProblem } = useRoom(id, 3_000);
  const reader = useReader(wallet);
  const [log, setLog] = useState<LogLine[]>([]);
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<Problem>();
  const [owes, setOwes] = useState(SUGGESTED);
  const [lens, setLens] = useState<'you' | 'others'>('you');
  const [shape, setShape] = useState<'debts' | 'net'>('debts');

  useEffect(() => {
    if (wallet) setId((now) => now ?? savedRoom(wallet.address));
  }, [wallet]);

  const step = useCallback(async <T,>(text: string, work: () => Promise<T>): Promise<T> => {
    setLog((lines) => [...lines, { text, state: 'now' }]);
    const result = await work();
    const hash = (result as { transactionHash?: string; hash?: string } | undefined)?.transactionHash ?? (result as { hash?: string } | undefined)?.hash;
    setLog((lines) => lines.map((line, i) => (i === lines.length - 1 ? { ...line, state: 'done', hash } : line)));
    return result;
  }, []);

  const run = useCallback(async (name: string, work: () => Promise<void>) => {
    setBusy(name);
    setProblem(undefined);
    setLog([]);
    try {
      await work();
    } catch (error) {
      setProblem(explain(error));
      setLog((lines) => lines.filter((line) => line.state === 'done'));
    } finally {
      setBusy(undefined);
    }
  }, []);

  // ---- what this visitor can see -------------------------------------------------------------

  const readable = room && room.submitted[SEAT] ? readableBy(room, SEAT) : [];
  const unread = readable.filter((handle) => reader.clear[handle] === undefined);
  const unreadKey = unread.join();
  const isGuest = wallet?.kind === 'guest';
  useEffect(() => {
    // A guest wallet signs by itself, so its values open as soon as they exist.
    if (isGuest && unreadKey && !reader.busy && !reader.problem) void reader.read(unreadKey.split(',') as Hex[]);
  }, [isGuest, unreadKey, reader]);

  const names = useMemo(() => room?.members.map(nameOf) ?? [], [room, nameOf]);
  const myDebts = room?.members.map((_, i) => (i === SEAT ? 0n : asAmount(reader.clear, room.lines[SEAT][i])));
  const myClaims = room?.members.map((_, i) => (i === SEAT ? 0n : asAmount(reader.clear, room.lines[i][SEAT])));
  const known = (list?: (bigint | undefined)[]) => (list?.every((v) => v !== undefined) ? (list as bigint[]).reduce((a, b) => a + b, 0n) : undefined);
  const totalOwes = known(myDebts);
  const totalOwed = known(myClaims);
  const myNet = totalOwes !== undefined && totalOwed !== undefined ? totalOwed - totalOwes : undefined;
  const settled = room?.stage === 'closed' ? (room.totals?.settled ?? asFlag(reader.clear, room.settledOk)) : undefined;

  useEffect(() => setShape(settled ? 'net' : 'debts'), [settled, id]);

  // ---- what this visitor can do --------------------------------------------------------------

  const start = (shortfall: boolean) =>
    run('start', async () => {
      const active = wallet ?? session.openGuest();
      await step('Getting test BNB for the network fees', () => ensureGas(active));
      void warmUp(active);
      const { id: opened } = await step('Four practice firms join you and enter their debts, encrypted', () => startPractice(active, shortfall));
      saveRoom(active.address, opened);
      setOwes(SUGGESTED);
      setId(opened);
    });

  const amounts = owes.map(parseMoney);
  const entered = amounts.every((a) => a !== undefined) ? (amounts as bigint[]).reduce((a, b) => a + b, 0n) : undefined;
  const enter = () =>
    run('enter', async () => {
      const { handles, proof } = await step('Encrypting your four amounts in this browser', () => encryptAmounts(wallet!, amounts as bigint[]));
      await step('Sending them to the room', () => submitRow(wallet!, id!, handles, proof));
      await refresh();
    });

  const agree = () =>
    run('agree', async () => {
      if (!room!.funded[SEAT]) {
        if (!(await mayCollect(wallet!.address))) await step('Letting Netroom collect from your balance for one hour', () => letNetroomCollect(wallet!));
        await step('Paying in your net amount, encrypted', () => fund(wallet!, id!, room!.version));
      }
      await step('The practice firms check their side and pay in', () => practiceFirmsPay(wallet!, id!));
      await refresh();
    });

  const publish = useCallback(
    // Read the sealed totals only from a node that already has the settle block (settleBlock) and re-read them on every
    // attempt, so we never ask Zama with the pre-settle gross/net a behind node returns.
    async (active: Wallet, roomId: bigint, settleBlock: bigint) => {
      DBG('publish() enter settleBlock=', String(settleBlock));
      const { values, proof } = await step("Reading the two totals from Zama's network, with proof. This can take a minute", () => publishTotals(() => sealedTotals(roomId, settleBlock)));
      DBG('publish() got totals, storing');
      await step('Storing the proven totals on chain', () => recordTotals(active, roomId, Boolean(values[0]), values[1] as bigint, values[2] as bigint, proof));
      DBG('publish() done');
    },
    [step],
  );

  const close = () =>
    run('settle', async () => {
      const receipt = await step('Paying everyone in one transaction', () => settle(wallet!, id!));
      const settleBlock = receipt.blockNumber;
      const closed = await refresh();
      DBG('close() settleBlock=', String(settleBlock), 'publishTotals=', closed?.publishTotals, 'totals=', !!closed?.totals);
      if (closed?.publishTotals && !closed.totals) {
        await publish(wallet!, id!, settleBlock);
        await refresh();
      }
    });

  const readTotals = () =>
    run('totals', async () => {
      await publish(wallet!, room!.id, BigInt(room!.closedBlock));
      await refresh();
    });

  // Keep asking for the totals in the background, slowly, while the room is closed and they are not stored yet — so a
  // visitor whose relayer was slow (or who left the tab mid-wait) gets them without a reload or a click. It reads the
  // sealed totals from a node past the settle block (room.closedBlock) on every try, so it never asks Zama with the
  // pre-settle handles. It stops the moment the totals are recorded, and yields while a foreground publish is running.
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const BG_EVERY = 20_000;
  const BG_PATIENCE = 30_000;
  useEffect(() => {
    const r0 = room;
    if (!r0 || !wallet || !(r0.stage === 'closed' && r0.publishTotals && !r0.totals)) return;
    const settleBlock = BigInt(r0.closedBlock);
    DBG('bg poller ARMED room=', r0.id, 'settleBlock=', String(settleBlock));
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!stop && !busyRef.current) {
        try {
          const { values, proof } = await publishTotals(() => sealedTotals(r0.id, settleBlock), BG_PATIENCE);
          if (!stop) {
            await recordTotals(wallet, r0.id, Boolean(values[0]), values[1] as bigint, values[2] as bigint, proof);
            await refresh();
            DBG('bg tick stored totals');
            return; // the next render has room.totals, so this effect's condition is false and it won't reschedule
          }
        } catch (e) { DBG('bg tick failed', e instanceof Error ? e.message.slice(0, 60) : ''); }
      }
      if (!stop) timer = setTimeout(tick, BG_EVERY);
    };
    timer = setTimeout(tick, BG_EVERY);
    return () => { DBG('bg poller TEARDOWN room=', r0.id); stop = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room?.stage, room?.publishTotals, room?.totals, room?.id, room?.closedBlock, wallet]);

  const without = (short: number) =>
    run('rerun', async () => {
      const deadline = Math.floor(Date.now() / 1000) + 2 * 3600;
      const next = await step(`Starting again without ${names[short]}`, () => rerun(wallet!, id!, room!.members.map((_, i) => i !== short), deadline));
      saveRoom(wallet!.address, next.id);
      setId(next.id);
    });

  const restart = () => {
    if (wallet) saveRoom(wallet.address, undefined);
    setId(undefined);
    setLog([]);
    setProblem(undefined);
  };

  // ---- the page ------------------------------------------------------------------------------

  if (!deployment) return <NotDeployed />;

  if (id !== undefined && !room) {
    return (
      <div className="wrap work">
        {roomProblem ? <ProblemNote problem={roomProblem} onRetry={() => void refresh()} /> : <Spinner />}
      </div>
    );
  }

  if (!room) return <Intro busy={busy === 'start'} log={log} problem={problem} onStart={start} guest={!wallet || isGuest} />;

  const others = room.members.map((_, i) => i).filter((i) => i !== SEAT);
  const everyoneIn = room.funded.every(Boolean);
  const now = !room.submitted[SEAT] ? 0 : !everyoneIn ? 1 : room.stage === 'open' ? 2 : 3;
  const seesOwn = lens === 'you';

  const debts = room.members.flatMap((_, from) =>
    room.members.flatMap((_, to) => {
      if (from === to || !room.submitted[from]) return [];
      const mine = from === SEAT || to === SEAT;
      return [{ from, to, amount: mine && seesOwn ? asAmount(reader.clear, room.lines[from][to]) : undefined }];
    }),
  );
  const nets = room.members.map((_, i) => ({ amount: i === SEAT && seesOwn ? myNet : undefined }));
  const gross = room.totals?.settled ? room.totals.gross : undefined;
  const net = room.totals?.settled ? room.totals.net : undefined;

  const marks = ['Enter what you owe', 'Check, agree and pay in', 'Settle', 'Done'];
  const state = (i: number) => (i < now ? 'done' : i === now ? 'now' : 'later');

  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>{room.previous ? 'Second try, one firm fewer' : 'Practice room'}</h1>
        <p className="muted">
          You and {others.length === 4 ? 'four' : 'three'} practice firms owe each other money. The firms are contracts we wrote for this test and the money is test
          money. The encryption, the netting and the payments are real, on BNB Smart Chain testnet.
        </p>
      </div>

      <div className="split">
        <div className="side stack">
          <figure className="table-figure">
            <Table
              names={names}
              debts={debts}
              nets={nets}
              view={shape}
              you={SEAT}
              notes={room.members.map((_, i) => (room.funded[i] ? 'paid in' : room.submitted[i] ? 'debts entered' : 'not yet'))}
              centre={net !== undefined ? { big: money(net), small: 'paid in total' } : undefined}
              description={`${names.length} firms around a table. ${shape === 'debts' ? `${debts.length} encrypted debts between them.` : 'One payment per firm.'}`}
            />
            <figcaption className="cap">
              <span>
                <span className="sealed">sealed</span> {seesOwn ? 'You cannot read this, and neither can we.' : 'This is all that anyone else can see.'}
              </span>
              {room.stage === 'closed' && settled && (
                <button className="button compact on-ink" onClick={() => setShape(shape === 'net' ? 'debts' : 'net')}>
                  {shape === 'net' ? 'Show every debt' : 'Show one payment each'}
                </button>
              )}
            </figcaption>
          </figure>
          <Segments
            label="Whose eyes"
            value={lens}
            onChange={setLens}
            options={[
              { value: 'you', label: 'What you see' },
              { value: 'others', label: 'What everyone else sees' },
            ]}
          />
        </div>

        <ol className="trail">
          <Step title={marks[0]} state={state(0)} n={1}>
            {now === 0 ? (
              <>
                <p>
                  What do you owe each firm? These amounts are only a suggestion, so put in your own. Zeros are encrypted too: nobody can tell whom you don't owe.
                </p>
                <div>
                  {others.map((i, k) => (
                    <div className="owe-row" key={i}>
                      <label htmlFor={`owe-${i}`}>{names[i]}</label>
                      <input
                        id={`owe-${i}`}
                        inputMode="decimal"
                        autoComplete="off"
                        value={owes[k]}
                        disabled={Boolean(busy)}
                        aria-invalid={amounts[k] === undefined}
                        onChange={(event) => setOwes((list) => list.map((v, j) => (j === k ? event.target.value : v)))}
                      />
                    </div>
                  ))}
                  <div className="sum-line total">
                    <span>You owe in total</span>
                    {entered !== undefined ? <Amount value={entered} /> : <span>?</span>}
                  </div>
                  {entered !== undefined && entered > GIFT && (
                    <p className="small" role="alert">
                      You hold {money(GIFT)} in test money here. Enter no more than that in total, so that you can pay whatever the others owe you.
                    </p>
                  )}
                </div>
                <div className="actions">
                  <button className="button" disabled={Boolean(busy) || entered === undefined || entered > GIFT} onClick={enter}>
                    <Busy busy={busy === 'enter'} label="Sealing…">
                      Encrypt and submit
                    </Busy>
                  </button>
                </div>
              </>
            ) : (
              <p className="small muted">
                {totalOwes !== undefined ? (
                  <>
                    You owe <Amount value={totalOwes} /> in total. Only you and each firm can read its line.
                  </>
                ) : (
                  'Your debts are in the room, encrypted.'
                )}
              </p>
            )}
          </Step>

          <Step title={marks[1]} state={state(1)} n={2}>
            {now === 1 && (
              <>
                <p>Each firm has entered what it owes you. You can read those lines, because they are about you. Paying in means you agree.</p>
                <div>
                  {others.map((i) => (
                    <div className="sum-line" key={i}>
                      <span>{names[i]} owes you</span>
                      {myClaims![i] !== undefined ? <Amount value={myClaims![i]!} fresh /> : <Sealed handle={room.lines[i][SEAT]} title="Encrypted for you. Not read yet." />}
                    </div>
                  ))}
                  <div className="sum-line">
                    <span>You owe</span>
                    {totalOwes !== undefined ? <Amount value={totalOwes} /> : <Sealed />}
                  </div>
                  <div className="sum-line total">
                    <span>{myNet === undefined ? 'Your one payment' : myNet >= 0n ? 'You will receive' : 'You will pay'}</span>
                    {myNet !== undefined ? <Amount value={myNet < 0n ? -myNet : myNet} tone={myNet >= 0n ? 'in' : 'out'} fresh /> : <Sealed />}
                  </div>
                </div>
                {!isGuest && unread.length > 0 && !reader.busy && (
                  <button className="button plain" onClick={() => void reader.read(unread)}>
                    Read my lines (one signature, no fee)
                  </button>
                )}
                {reader.busy && (
                  <p className="actions small muted">
                    <Spinner /> Asking Zama's network to open your lines for you…
                  </p>
                )}
                <ProblemNote problem={reader.problem} onRetry={() => void reader.read(unread)} />
                {reader.problem?.relayer && <p className="small muted">You can still go on. Settling does not need anything to be decrypted.</p>}
                <div className="actions">
                  <button className="button" disabled={Boolean(busy)} onClick={agree}>
                    <Busy busy={busy === 'agree'} label="Paying in…">
                      {room.funded[SEAT] ? 'Let the firms pay in' : 'Agree and pay in'}
                    </Busy>
                  </button>
                </div>
                <p className="small muted">Everyone makes this payment, also the firms that are owed money: they pay in an encrypted zero. That hides who pays and who gets paid.</p>
              </>
            )}
            {now > 1 && <p className="small muted">All {room.members.length} payments are in, all encrypted.</p>}
          </Step>

          <Step title={marks[2]} state={state(2)} n={3}>
            {now === 2 && (
              <>
                <p>
                  The contract now checks, still encrypted, that every payment covers its firm's net debt. If so, everyone is paid at once. If one is short, everyone gets their
                  money back.
                </p>
                <div className="actions">
                  <button className="button" disabled={Boolean(busy)} onClick={close}>
                    <Busy busy={busy === 'settle'} label="Settling…">
                      Settle everything
                    </Busy>
                  </button>
                </div>
              </>
            )}
            {now > 2 && (
              <p className="small muted">
                {settled === false ? `One transaction gave all ${room.members.length} members their money back.` : `One transaction paid all ${room.members.length} members.`}
              </p>
            )}
          </Step>

          <Step title={marks[3]} state={now === 3 ? 'now' : 'later'} n={4}>
            {now === 3 && (
              <Result
                room={room}
                names={names}
                settled={settled}
                myNet={myNet}
                gross={gross}
                net={net}
                short={shortSeats(asAmount(reader.clear, room.seats[SEAT].whoPaid), room.members.length)?.[0] ?? -1}
                busy={busy}
                onWithout={without}
                onReadTotals={readTotals}
                onStart={(shortfall) => {
                  restart();
                  void start(shortfall);
                }}
              />
            )}
          </Step>
        </ol>
      </div>

      <div className="stack" style={{ marginTop: 28, maxWidth: 640 }}>
        <Log lines={log} />
        <ProblemNote problem={problem} />
        {problem && room.stage === 'closed' && !room.totals && problem.relayer && (
          <p className="small muted">Everyone has been paid. Only reading the result has to wait.</p>
        )}
        <p>
          <button className="link-button small" onClick={restart} disabled={Boolean(busy)}>
            Start over
          </button>
        </p>
      </div>
    </div>
  );
}

function Step({ title, state, n, children }: { title: string; state: string; n: number; children?: React.ReactNode }) {
  return (
    <li data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
      <span className="rail">
        <span className="mark">{state === 'done' ? '✓' : n}</span>
      </span>
      <div className="what">
        <h3>{title}</h3>
        {children}
      </div>
    </li>
  );
}

function Log({ lines }: { lines: LogLine[] }) {
  if (!lines.length) return null;
  return (
    <ul className="log" aria-live="polite">
      {lines.map((line, i) => (
        <li key={i} data-state={line.state}>
          {line.state === 'now' ? <Spinner /> : <span aria-hidden="true">✓</span>}
          <span>{line.text}</span>
          {line.hash ? <TxLink hash={line.hash} /> : <span />}
        </li>
      ))}
    </ul>
  );
}

function Intro({ busy, log, problem, onStart, guest }: { busy: boolean; log: LogLine[]; problem?: Problem; onStart: (shortfall: boolean) => void; guest: boolean }) {
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>Settle a room yourself</h1>
        <p className="muted" style={{ fontSize: 19 }}>
          Four practice firms sit down with you. Everyone owes somebody. You enter your debts, check what the others say they owe you, and settle everything with one payment each.
        </p>
      </div>
      <div className="stack wide" style={{ maxWidth: 640 }}>
        <div className="actions">
          <button className="button" disabled={busy} onClick={() => onStart(false)}>
            <Busy busy={busy} label="Opening the room…">
              Start
            </Busy>
          </button>
          <button className="button plain" disabled={busy} onClick={() => onStart(true)}>
            Start with a firm that can't pay
          </button>
        </div>
        <Log lines={log} />
        <ProblemNote problem={problem} />
        <ul className="list small">
          {guest && <li>No wallet needed. We make a throwaway one in this browser and pay its test gas.</li>}
          <li>You get 5,000 in test cUSDC, Zama's encrypted version of test USDC.</li>
          <li>Part of every firm's debts is drawn at random under encryption, so we don't know the exact amounts either.</li>
          <li>The first encryption downloads a key of about 5 MB and takes about 20 seconds, longer on a phone.</li>
        </ul>
      </div>
    </div>
  );
}

function Result({
  room,
  names,
  settled,
  myNet,
  gross,
  net,
  short,
  busy,
  onWithout,
  onReadTotals,
  onStart,
}: {
  room: Room;
  names: string[];
  settled?: boolean;
  myNet?: bigint;
  gross?: bigint;
  net?: bigint;
  short: number;
  busy?: string;
  onWithout: (seat: number) => void;
  onReadTotals: () => void;
  onStart: (shortfall: boolean) => void;
}) {
  const [broke, setBroke] = useState(-1);
  useEffect(() => {
    // If Zama's relayer is down we can't read who was short, but in a practice room we know who it can be.
    practiceFirms().then((firms) => setBroke(room.members.findIndex((m) => isAddressEqual(m, firms[4]))), () => undefined);
  }, [room.members]);
  const missing = short >= 0 ? short : broke;
  const goOnWithout = !room.next && missing >= 0 && (
    <>
      <div className="actions">
        <button className="button on-ink" disabled={Boolean(busy)} onClick={() => onWithout(missing)}>
          <Busy busy={busy === 'rerun'} label="Starting again…">
            Settle without {names[missing]}
          </Busy>
        </button>
      </div>
      <p className="muted small" aria-live="polite">
        {busy && busy !== 'rerun'
          ? 'You can go on in a moment. The page is still reading the result from Zama\'s network and storing it, which takes up to a minute.'
          : 'Nobody has to enter anything again. The remaining debts are carried over, still encrypted.'}
      </p>
    </>
  );

  if (settled === undefined) {
    return (
      <div className="stack">
        <div className="result">
          <h2>Everyone has been paid. The outcome is still sealed.</h2>
          <p className="muted">
            The contract has paid out in one transaction: the net amounts if every payment was complete, everyone's own money back if one was short. It did that without opening anything, so
            the result has to be read separately, through Zama's network.
          </p>
          {broke >= 0 && <p>{names[broke]} has no money in this run, so expect a refund.</p>}
          <div className="actions">
            <button className="button on-ink" disabled={Boolean(busy)} onClick={onReadTotals}>
              <Busy busy={busy === 'totals' || busy === 'settle'} label="Reading…">
                Read the result
              </Busy>
            </button>
          </div>
          {broke >= 0 && goOnWithout}
        </div>
      </div>
    );
  }

  if (!settled) {
    return (
      <div className="result">
        <h2>{names[missing] ?? 'One firm'} could not pay, so everyone got their money back</h2>
        <p className="muted">
          All or nothing: no firm paid without being paid. Members that were not short themselves can see who was, but not by how much. Outsiders only learn that the room did not settle.
        </p>
        {goOnWithout}
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="result">
        {gross !== undefined && net !== undefined ? (
          <>
            <h2>
              <span className="mono">{money(gross)}</span> of debt, settled with <span className="mono">{money(net)}</span>
            </h2>
            <p className="muted">
              {percent(gross - net, gross)}% less money had to move. These two totals are the only amounts this room makes public, and they carry a proof that anyone can check.
            </p>
          </>
        ) : (
          <>
            <h2>Every debt in the room is settled</h2>
            {busy ? (
              <p className="muted" role="status">
                <Spinner /> Zama's network is opening the two totals that this room makes public. That takes about 20 seconds.
              </p>
            ) : (
              <>
                <p className="muted">The two public totals have not been read yet. The page keeps asking for them.</p>
                <button className="button on-ink" onClick={onReadTotals}>
                  Read the totals now
                </button>
              </>
            )}
          </>
        )}
        {myNet !== undefined && (
          <p>
            {myNet === 0n ? 'You came out even.' : myNet > 0n ? 'You received ' : 'You paid '}
            {myNet !== 0n && <span className="amount">{money(myNet < 0n ? -myNet : myNet)}</span>}
            {myNet !== 0n && '. No other firm can see that.'}
          </p>
        )}
      </div>
      <div className="actions">
        <Link className="button" href={`/break-in/${room.id}`}>
          Try to read the others' debts
        </Link>
        <Link className="button plain" href={`/check/${room.id}`}>
          Check it as a stranger
        </Link>
        {!room.previous && (
          <button className="button plain" disabled={Boolean(busy)} onClick={() => onStart(true)}>
            Now with a firm that can't pay
          </button>
        )}
        <button className="button plain" onClick={() => go('/rooms')}>
          Open a room with real people
        </button>
      </div>
    </div>
  );
}

function NotDeployed() {
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>Not live yet</h1>
        <p>Netroom has not been deployed to BNB Smart Chain testnet yet. The source code and its tests are on GitHub.</p>
      </div>
    </div>
  );
}
