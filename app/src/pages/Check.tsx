import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { isAddressEqual, zeroHash, type Address, type Hex } from 'viem';
import { deployment, UNIT } from '../chain/config';
import { explain, type Problem } from '../chain/errors';
import { readPublic } from '../chain/fhe';
import type { Room } from '../chain/netroom';
import { publicClient } from '../chain/wallet';
import { money, percent, shortAddress, shortHandle } from '../lib/money';
import { Link } from '../lib/router';
import { useSession } from '../lib/session';
import { useRoom } from '../lib/useRoom';
import { AddressLink, Amount, Busy, ProblemNote, Sealed, Spinner, TxLink } from '../ui/bits';
import { loadHistory, proofOnChain, signaturesIn, totalsAreSigned, type History, type RoomStep, type Totals } from './checkChain';
import { DebtBook } from './DebtBook';
import './check.css';

export default function Check({ id }: { id: bigint }) {
  const { room, missing, problem, refresh } = useRoom(deployment ? id : undefined, 8_000);
  const { nameOf } = useSession();
  const names = useMemo(() => room?.members.map((m) => (room.practice ? practiceName(nameOf(m), m) : shortAddress(m))) ?? [], [room, nameOf]);
  const history = useHistory(room);

  if (!deployment) return <Page title="Not live yet" intro={<p className="muted">Netroom has not been deployed to BNB Smart Chain testnet yet.</p>} />;
  if (missing) return <Page title={`There is no room ${id}`} intro={<p className="muted">Rooms are numbered from 1, in the order in which they were opened.</p>} />;
  if (!room) {
    return <div className="wrap work">{problem ? <ProblemNote problem={problem} onRetry={() => void refresh()} /> : <Spinner />}</div>;
  }

  return (
    <Page
      title={`Room ${id}, seen by a stranger`}
      intro={
        <>
          <p className="muted">
            This is what the chain shows about this room, to you and to anyone else. You need no wallet to see it. A yellow bar stands for an encrypted amount and shows the start of its
            number on the chain. The amount itself is nowhere on the chain in readable form.
          </p>
          {room.practice && (
            <p className="muted">This is a practice room. Apart from the visitor, its firms are contracts we run, and we gave them their names. The chain only has addresses.</p>
          )}
        </>
      }
    >
      <section className="check-section">
        <h2>What they owe each other</h2>
        <DebtBook room={room} names={names} />
        <p className="small muted" style={{ maxWidth: 760 }}>
          Every member enters a line for every other member. Where it owes nothing, it enters an encrypted zero, which looks like any other amount.
        </p>
        {room.submitted.some(Boolean) && (
          <div className="actions">
            <Link className="button plain" href={`/break-in/${id}`}>
              Try to read them
            </Link>
          </div>
        )}
      </section>
      <Proof room={room} history={history.value} />
      <div className="two">
        <Members room={room} names={names} />
        <Facts room={room} opener={who(room.opener, room, names)} />
      </div>
      <Learnable room={room} />
      <Steps room={room} names={names} history={history} />
    </Page>
  );
}

function Page({ title, intro, children }: { title: string; intro: ReactNode; children?: ReactNode }) {
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>{title}</h1>
        {intro}
      </div>
      {children && <div className="check-page">{children}</div>}
    </div>
  );
}

const OUTCOME: Record<Room['stage'], [text: string, tone: string]> = {
  open: ['Open', 'wait'],
  closed: ['Closed', 'good'],
  unwound: ['Called off', 'bad'],
};

/** A firm that has no name in a practice room is the person who tried it. */
export const practiceName = (name: string, address: Address) => (name === shortAddress(address) ? 'Visitor' : name);

function who(address: Address, room: Room, names: string[]) {
  if (deployment && isAddressEqual(address, deployment.practiceDesk)) return 'the practice desk';
  const seat = room.members.findIndex((m) => isAddressEqual(m, address));
  return seat >= 0 ? names[seat] : shortAddress(address);
}

// ------------------------------------------------------------------------------------------------
// Public facts
// ------------------------------------------------------------------------------------------------

function Members({ room, names }: { room: Room; names: string[] }) {
  const missing = room.stage === 'open' ? 'not yet' : 'no';
  return (
    <section className="check-section">
      <h2>What each member did</h2>
      <table className="plain-table stack-table">
        <thead>
          <tr>
            <th scope="col">Member</th>
            <th scope="col">Debts entered</th>
            <th scope="col">Paid in</th>
            <th scope="col">Paid out</th>
          </tr>
        </thead>
        <tbody>
          {room.members.map((address, i) => (
            <tr key={address}>
              <th scope="row">
                {room.practice && <div>{names[i]}</div>}
                <AddressLink address={address} />
              </th>
              <td data-label="Debts entered">{room.submitted[i] ? 'yes' : missing}</td>
              <td data-label="Paid in">{room.funded[i] ? <Sealed handle={room.seats[i].paidIn} /> : missing}</td>
              <td data-label="Paid out">{room.seats[i].paidOut !== zeroHash ? <Sealed handle={room.seats[i].paidOut} /> : room.stage === 'open' ? 'not yet' : 'nothing'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">
        {room.stage === 'unwound'
          ? 'You can see who had paid in when the room was called off. You cannot see how much, and it may have been zero.'
          : 'Everyone pays in and everyone is paid out, also when the amount is zero. So this table does not tell you who had to pay and who got money.'}
      </p>
    </section>
  );
}

function Facts({ room, opener }: { room: Room; opener: string }) {
  const opened = useBlockTime(room.openedBlock);
  const closed = useBlockTime(room.closedBlock);
  const [outcome, tone] = OUTCOME[room.stage];
  return (
    <section className="check-section">
      <h2>What is public</h2>
      <dl>
        <Fact label="State">
          <span className={`pill ${tone}`}>{outcome}</span>
        </Fact>
        <Fact label="Opened">
          {opened && `${opened}, `}block {room.openedBlock}, by <span className="whole">{opener}</span>
        </Fact>
        <Fact label="Deadline">{dateTime(room.deadline)}</Fact>
        {room.closedBlock > 0 && (
          <Fact label={outcome}>
            {closed && `${closed}, `}block {room.closedBlock}
          </Fact>
        )}
        <Fact label="Publishes its totals">{room.publishTotals ? 'Yes. That was chosen when it opened.' : 'No. That was chosen when it opened.'}</Fact>
        {room.totals && (
          <Fact label="Stored totals">{room.totals.settled ? `${money(room.totals.gross)} owed, ${money(room.totals.net)} paid` : 'Not settled, everyone was refunded'}</Fact>
        )}
        {room.terms !== zeroHash && (
          <Fact label="Agreement hash">
            <span className="mono small" title={room.terms}>
              {shortHandle(room.terms)}
            </span>
          </Fact>
        )}
        {room.previous && (
          <Fact label="Carried over from">
            <Link href={`/check/${room.previous}`}>Room {room.previous.toString()}</Link>
          </Fact>
        )}
        {room.next && (
          <Fact label="Started again as">
            <Link href={`/check/${room.next}`}>Room {room.next.toString()}</Link>
          </Fact>
        )}
        <Fact label="Contract">
          <AddressLink address={deployment!.netroom} />
        </Fact>
      </dl>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="fact-line">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const dateTime = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** The date of a block, or nothing if the node does not have it any more. */
function useBlockTime(block: number) {
  const [time, setTime] = useState<string>();
  useEffect(() => {
    if (!block) return;
    let current = true;
    publicClient.getBlock({ blockNumber: BigInt(block) }).then(
      ({ timestamp }) => current && setTime(dateTime(Number(timestamp))),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [block]);
  return time;
}

// ------------------------------------------------------------------------------------------------
// The proof
// ------------------------------------------------------------------------------------------------

function Proof({ room, history }: { room: Room; history?: History }) {
  return (
    <section className="check-section" id="proof">
      <h2>Check the totals yourself</h2>
      {room.stage === 'closed' && room.publishTotals ? <ProofSteps room={room} history={history} /> : <NothingToCheck room={room} />}
    </section>
  );
}

function NothingToCheck({ room }: { room: Room }) {
  let text = 'This room is still open. When it closes, its two totals become public and you can check them here.';
  if (room.stage === 'unwound') {
    text = 'This room was called off before every member had paid in, so it has no totals. Everyone who had paid in got the same amount back.';
  } else if (!room.publishTotals) {
    text =
      room.stage === 'closed'
        ? 'This room keeps its totals to itself, so there is nothing to check. You can see that it closed. You cannot see whether it settled or everyone was refunded, or how much money it was about. Only its members can read the outcome.'
        : 'This room keeps its totals to itself. When it closes, you will see that it closed, but not whether it settled or how much money it was about.';
  }
  return (
    <div className="stack" style={{ maxWidth: 680 }}>
      <p>{text}</p>
      {!room.publishTotals && room.members.length === 3 && (
        <p className="muted small">A room of three can never publish its totals. Each firm could work out from them what the other two owe each other.</p>
      )}
    </div>
  );
}

interface Answer {
  totals: Totals;
  proof: Hex;
  source: 'zama' | 'chain';
}

type Mark = 'later' | 'now' | 'done' | 'failed';

/** With a proof on the chain there is another way to check, so we don't keep a visitor waiting for Zama's network. */
const PATIENCE_WITH_STORED_PROOF = 15_000;

async function askZama(room: Room, stored?: boolean): Promise<Answer> {
  const { values, proof } = await readPublic([room.settledOk, room.gross, room.net], stored ? PATIENCE_WITH_STORED_PROOF : undefined);
  return { totals: { settled: Boolean(values[0]), gross: BigInt(values[1]), net: BigInt(values[2]) }, proof, source: 'zama' };
}

async function askChain(history: History): Promise<Answer> {
  const found = await proofOnChain(history);
  if (!found) throw new Error('This room has no stored proof that can be read.');
  return { ...found, source: 'chain' };
}

const sameTotals = (a: Totals, b: Totals) => a.settled === b.settled && a.gross === b.gross && a.net === b.net;

function ProofSteps({ room, history }: { room: Room; history?: History }) {
  const [busy, setBusy] = useState<'check' | 'false'>();
  const [problem, setProblem] = useState<Problem>();
  const [answer, setAnswer] = useState<Answer>();
  const [signed, setSigned] = useState<boolean>();
  const [refused, setRefused] = useState<boolean>();
  const hasStoredProof = history?.steps.some((step) => step.events.some((event) => event.eventName === 'TotalsRecorded'));

  const run = async (get: () => Promise<Answer>) => {
    setBusy('check');
    setProblem(undefined);
    setAnswer(undefined);
    setSigned(undefined);
    setRefused(undefined);
    try {
      const found = await get();
      setAnswer(found);
      setSigned(await totalsAreSigned(room, found.totals, found.proof));
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setBusy(undefined);
    }
  };

  const falseNet = answer && answer.totals.net + UNIT;
  const tryFalse = async () => {
    setBusy('false');
    setProblem(undefined);
    try {
      setRefused(!(await totalsAreSigned(room, { ...answer!.totals, net: falseNet! }, answer!.proof)));
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setBusy(undefined);
    }
  };

  const same = answer && room.totals && sameTotals(answer.totals, room.totals);
  const stopped = Boolean(problem);
  const readMark: Mark = answer ? 'done' : busy ? 'now' : stopped ? 'failed' : 'later';
  const signedMark: Mark = signed !== undefined ? (signed ? 'done' : 'failed') : !answer ? 'later' : stopped ? 'failed' : 'now';
  const sameMark: Mark = !signed || !room.totals ? 'later' : same ? 'done' : 'failed';

  return (
    <>
      <p style={{ maxWidth: 680 }}>
        This room publishes three things and nothing else: whether it settled, how much was owed in total, and how much had to be paid. You don't have to take our word for them.
      </p>
      {!signed && (
        <div className="actions">
          <button className="button" disabled={Boolean(busy)} onClick={() => void run(() => askZama(room, hasStoredProof))}>
            <Busy busy={busy === 'check'} label="Checking…">
              Check the totals
            </Busy>
          </button>
          <span className="small muted">No wallet, no fee.</span>
        </div>
      )}
      <div className="two">
        <ol className="trail">
          <ProofLine n={1} mark={readMark} title="Read the three published values">
            {answer ? (
              <>
                <TotalsList totals={answer.totals} />
                <p className="small muted">
                  {answer.source === 'zama'
                    ? "Zama's network opened these three ciphertexts, because the contract marked them as public. It refuses to open the others for you."
                    : 'These values and their proof come from the transaction that stored the totals.'}
                </p>
              </>
            ) : (
              <p className="small">{busy ? "Asking Zama's network. This can take a few seconds." : "Zama's network opens them for anyone and signs the answer."}</p>
            )}
            {!answer && <ProblemNote problem={problem} onRetry={() => void run(() => askZama(room, hasStoredProof))} />}
            {!answer && problem && history && hasStoredProof && (
              <div className="actions">
                <button className="button plain" disabled={Boolean(busy)} onClick={() => void run(() => askChain(history))}>
                  Use the proof stored on the chain
                </button>
              </div>
            )}
          </ProofLine>
          <ProofLine n={2} mark={signedMark} title="Have the chain check the signatures">
            {signed ? (
              <p className="small muted">
                The signatures are genuine ({signaturesIn(answer!.proof)} in this proof). So these are the values inside the ciphertexts of this room, and nobody changed them on the way. This
                was a free read, not a transaction.
              </p>
            ) : signed === false ? (
              <p className="small">The signatures do not match these values. Don't rely on them.</p>
            ) : (
              <p className="small">Zama's verifier contract knows who may sign. It accepts a value only with their signatures.</p>
            )}
            {answer && signed === undefined && <ProblemNote problem={problem} onRetry={() => void run(() => askZama(room, hasStoredProof))} />}
          </ProofLine>
          <ProofLine n={3} mark={sameMark} title="Compare with what Netroom stored">
            {!room.totals ? (
              <p className="small">Nobody has stored the totals in the Netroom contract yet. Anyone can. Until then the first two steps are all the proof you need.</p>
            ) : sameMark === 'later' ? (
              <p className="small">The contract keeps a copy of the totals, so that everyone sees the same ones.</p>
            ) : same ? (
              <p className="small muted">All three are the same. So the totals on this website and in the contract are the real ones.</p>
            ) : (
              <p className="small">They are different. That should be impossible, so please don't rely on these totals.</p>
            )}
          </ProofLine>
        </ol>

        <div>
          {signed && answer && (
            <div className="result" role="status">
              <Verdict totals={answer.totals} />
              {refused === undefined ? (
                <div className="actions">
                  <button className="button on-ink" disabled={Boolean(busy)} onClick={() => void tryFalse()}>
                    <Busy busy={busy === 'false'} label="Asking…">
                      Now try it with a false total
                    </Busy>
                  </button>
                </div>
              ) : (
                <p>
                  {refused
                    ? `We sent the same signatures with ${money(falseNet!)} instead of ${money(answer.totals.net)} as the amount paid. The chain refused it.`
                    : 'The chain accepted a false total. Something is wrong, so please do not rely on these totals.'}
                </p>
              )}
              <ProblemNote problem={problem} />
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function ProofLine({ n, mark, title, children }: { n: number; mark: Mark; title: string; children: ReactNode }) {
  return (
    <li data-state={mark} data-proof={n}>
      <span className="rail">
        <span className="mark">{mark === 'done' ? '✓' : mark === 'failed' ? '×' : mark === 'now' ? <Spinner /> : n}</span>
      </span>
      <div className="what">
        <h3>{title}</h3>
        {children}
      </div>
    </li>
  );
}

function TotalsList({ totals }: { totals: Totals }) {
  return (
    <div className="proof-values">
      <div className="sum-line">
        <span>Did the room settle?</span>
        <strong className="amount revealed">{totals.settled ? 'yes' : 'no'}</strong>
      </div>
      <div className="sum-line">
        <span>Owed in total</span>
        <Amount value={totals.gross} fresh />
      </div>
      <div className="sum-line">
        <span>Paid in total</span>
        <Amount value={totals.net} fresh />
      </div>
    </div>
  );
}

function Verdict({ totals }: { totals: Totals }) {
  if (!totals.settled) {
    return (
      <>
        <h2>At least one firm was short, so everyone got their money back</h2>
        <p className="muted">
          The contract published zeros instead of the totals. So a stranger does not learn how much was owed, who was short, or by how much. Members that were not
          short themselves can see who was.
        </p>
      </>
    );
  }
  return (
    <>
      <h2>
        <span className="mono">{money(totals.gross)}</span> of debt, settled with <span className="mono">{money(totals.net)}</span>
      </h2>
      <p className="muted">
        {percent(totals.gross - totals.net, totals.gross)}% less money had to move. The proof covers these sums. It does not show whether the firms really owed each other this money. Only
        they know that.
      </p>
    </>
  );
}

// ------------------------------------------------------------------------------------------------
// What can and cannot be learned
// ------------------------------------------------------------------------------------------------

function canLearn(room: Room): string[] {
  const published = 'whether the room settled, how much was owed in total, and how much had to be paid';
  const outcome = {
    open: room.publishTotals ? `Once it closes: ${published}.` : 'Once it closes: only that it closed.',
    closed: room.publishTotals ? `The three published values: ${published}.` : 'That the room closed. Not whether it settled or everyone was refunded.',
    unwound: 'That the room was called off, and which members had not paid in by then.',
  }[room.stage];
  return [
    'Which addresses are in the room, and who opened it.',
    'When each member entered its debts, and when it paid in.',
    outcome,
    'Hints. A member that pays in twice was probably short the first time. A room that is started again probably failed, and shows who was left out. If the room settled, a wallet that never held cUSDC did not have to pay.',
    'How much ordinary USDC a member turns into cUSDC, or back. That happens in the token, outside this room, and those amounts are public.',
    'If a member lets an auditor read its lines: which address, and until when.',
    ...(room.practice ? ['In practice rooms only: what the practice firms owe, to within 1,023 dollars, and which firm was set up without money. That is in their source code.'] : []),
  ];
}

function cannotLearn(room: Room): string[] {
  const always = room.practice
    ? [
        'Whether the visitor owes a firm anything. A zero from its browser looks like any other amount.',
        'The exact amount of any debt, payment or payout.',
        'Which firms had to pay and which got money, unless a firm gives it away. See the hints.',
      ]
    : [
        'Who owes whom. A zero from a member\'s browser looks like any other amount.',
        'How much any firm owes, is owed, pays or gets.',
        'Which firms had to pay and which got money, unless a firm gives it away. See the hints.',
      ];
  if (room.stage === 'unwound') return [...always, 'How much each member got back.'];
  if (!room.publishTotals) return [...always, 'The totals. This room does not even add them up.', 'Whether the room settled. Only its members can read that.'];
  if (room.totals?.settled) return [...always, 'How the totals split between the firms.'];
  return [...always, 'If the room does not settle: how much was owed, and by how much a firm was short, unless it topped up in public.'];
}

function Learnable({ room }: { room: Room }) {
  return (
    <div className="two">
      <section className="check-section">
        <h2>What a stranger can learn</h2>
        <ul className="list learn">
          {canLearn(room).map((text) => (
            <li key={text}>
              <span className="open-dot" aria-hidden="true" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="check-section">
        <h2>What a stranger cannot learn</h2>
        <ul className="list learn">
          {cannotLearn(room).map((text) => (
            <li key={text}>
              <span className="sealed" aria-hidden="true" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
        <p className="small muted">
          We cannot learn it either: this website sees no more than you do. The key that could open the amounts is split between Zama's key holders, and no single one of them can use it.{' '}
            <Link href="/privacy">Who sees what</Link> lists everyone you have to trust.
        </p>
      </section>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
// The room's transactions
// ------------------------------------------------------------------------------------------------

interface Search {
  state: 'busy' | 'none' | 'ready';
  value?: History;
}

function useHistory(room: Room | undefined): Search {
  const [found, setFound] = useState<Search>({ state: 'busy' });
  // Looks again only when somebody did something in the room.
  const key = room && [room.id, room.stage, room.version, room.funded.join(), Boolean(room.totals), Boolean(room.next)].join('|');
  useEffect(() => {
    if (!room) return;
    let current = true;
    loadHistory(room).then(
      (value) => current && setFound(value ? { state: 'ready', value } : { state: 'none' }),
      () => current && setFound({ state: 'none' }),
    );
    return () => {
      current = false;
    };
  }, [key]);
  return found;
}

function Steps({ room, names, history }: { room: Room; names: string[]; history: Search }) {
  return (
    <section className="check-section">
      <h2>Its transactions</h2>
      {history.state === 'busy' && (
        <p className="actions small muted">
          <Spinner /> Looking for them…
        </p>
      )}
      {history.state === 'none' && (
        <p className="muted" style={{ maxWidth: 680 }}>
          The public nodes no longer have the event logs of this room, so we cannot list its transactions. Everything above comes from the contract itself and is not affected.
        </p>
      )}
      {history.value && (
        <>
          <ul className="list history">
            {history.value.steps.map((step) => (
              <li key={step.hash}>
                <span>{describe(step, room, names)}</span>
                <span className="small muted">block {step.block}</span>
                <TxLink hash={step.hash} />
              </li>
            ))}
          </ul>
          {!history.value.complete && <p className="small muted">This list may have gaps. Public nodes search old logs only in small pieces, and not all of them answered.</p>}
        </>
      )}
    </section>
  );
}

/** "A, B and C" */
const listed = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

function describe(step: RoomStep, room: Room, names: string[]): string {
  const say: string[] = [];
  const entered: string[] = [];
  const paid: string[] = [];
  for (const event of step.events) {
    if (event.eventName === 'RoomOpened') say.push(`${who(event.args.opener, room, names)} opened the room`);
    if (event.eventName === 'RowSubmitted') entered.push(who(event.args.member, room, names));
    if (event.eventName === 'Funded') paid.push(who(event.args.member, room, names));
    if (event.eventName === 'RoomClosed') say.push(`The room closed and paid out to all ${room.members.length} members at once`);
    if (event.eventName === 'RoomUnwound') say.push(`${who(event.args.by, room, names)} called the room off, and everyone who had paid in was refunded`);
    if (event.eventName === 'TotalsRecorded') say.push('The totals were stored, with their proof');
    if (event.eventName === 'PayoutHeld') say.push(`The payout to ${who(event.args.member, room, names)} was refused and is waiting for it`);
    if (event.eventName === 'RoomCarriedOver') say.push(`The room was started again as room ${event.args.toRoomId}`);
  }
  if (entered.length) say.push(`${listed(entered)} entered ${entered.length > 1 ? 'their' : entered[0] === 'You' ? 'your' : 'its'} debts`);
  if (paid.length) say.push(`${listed(paid)} paid in`);
  return say.map((text) => text[0].toUpperCase() + text.slice(1)).join('. ');
}
