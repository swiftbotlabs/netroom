import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { BaseError, getAddress, isAddress, isAddressEqual, type Address, type Hex } from 'viem';
import { deployment } from '../chain/config';
import { explain, type Problem } from '../chain/errors';
import { endView, giveView, readAsAuditor, viewExpiry, type ClearMap } from '../chain/fhe';
import { ensureGas } from '../chain/gas';
import { isEmpty, roomsOf, shortSeats, type Room } from '../chain/netroom';
import type { Wallet } from '../chain/wallet';
import { Link } from '../lib/router';
import { useSession } from '../lib/session';
import { asAmount, asFlag, readableBy, useRoom } from '../lib/useRoom';
import { Amount, Busy, ProblemNote, Sealed, Segments, Spinner } from '../ui/bits';
import { WalletButton } from '../ui/WalletButton';
import { DebtBook } from './DebtBook';
import './check.css';

const DAY = 86_400_000;

/** A link from a member to its auditor carries the member's address, so that nobody has to copy it. */
const linkedMember = () => new URLSearchParams(window.location.search).get('member') ?? '';

export default function Auditor() {
  const { wallet, ready } = useSession();
  const [part, setPart] = useState<'give' | 'read'>(() => (linkedMember() ? 'read' : 'give'));
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>Show one person your lines</h1>
        <p className="muted">
          An auditor or an accountant sometimes has to see what the others may not. A member can let one address read its own lines for a limited time. Everyone else keeps seeing sealed
          amounts, and the lines between other members stay sealed for the auditor too.
        </p>
      </div>
      <div className="stack wide">
        <div className="auditor-parts">
          <Segments
            label="What do you want to do"
            value={part}
            onChange={setPart}
            options={[
              { value: 'give', label: 'Let someone read my rooms' },
              { value: 'read', label: 'Read as an auditor' },
            ]}
          />
        </div>
        {!deployment ? (
          <p className="muted">Netroom has not been deployed to BNB Smart Chain testnet yet.</p>
        ) : !ready ? (
          <Spinner />
        ) : !wallet ? (
          <OpenWallet part={part} />
        ) : part === 'give' ? (
          <Give key={wallet.address} wallet={wallet} />
        ) : (
          <Read key={wallet.address} wallet={wallet} />
        )}
      </div>
    </div>
  );
}

function OpenWallet({ part }: { part: 'give' | 'read' }) {
  return (
    <div className="stack" style={{ maxWidth: 640 }}>
      <p>
        {part === 'give'
          ? 'Open the wallet that is a member of your rooms. Only that wallet can let somebody else read its lines.'
          : 'Open the wallet whose address the member gave the view to. It signs one message to show that it is you. That costs nothing.'}
      </p>
      <div className="actions">
        <WalletButton className="button" />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
// Shared pieces
// ------------------------------------------------------------------------------------------------

const VIEW_PROBLEMS: Record<string, Problem> = {
  DELEGATION_NOT_FOUND: { title: 'There is no view.', detail: 'This member has not let your address read its lines, or has ended the view.' },
  DELEGATION_EXPIRED: { title: 'This view has expired.', detail: 'Ask the member to give it again.' },
  DELEGATION_NOT_PROPAGATED: {
    title: "Zama's network does not know about this view yet.",
    detail: "The chain does. The news usually takes a few seconds to arrive. Wait a minute and try again. If it goes on, Zama's testnet relayer is probably down.",
    relayer: true,
  },
  DELEGATION_COOLDOWN: { title: 'That was too quick.', detail: 'A view can change only once per block. Wait a few seconds and try again.' },
  DELEGATION_EXPIRY_UNCHANGED: { title: 'This view already ends at that time.' },
  ACL_PAUSED: { title: 'Zama has paused all changes to views.', detail: 'Nothing was changed. Try again later.' },
};

function explainView(error: unknown): Problem {
  const { code, cause } = error as { code?: string; cause?: unknown };
  if (code && VIEW_PROBLEMS[code]) return VIEW_PROBLEMS[code];
  // The SDK wraps what the network said about a failed transaction.
  return explain(code === 'TRANSACTION_REVERTED' && cause instanceof BaseError ? cause : error);
}

const until = (seconds: bigint) =>
  new Date(Number(seconds) * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const isActive = (expiry: bigint) => Number(expiry) * 1000 > Date.now();

/** Says what is wrong with a typed address, or nothing if it can be used. */
function addressTrouble(text: string, own: Address): string | undefined {
  if (!isAddress(text, { strict: false })) return 'A complete address starts with 0x and has 42 characters.';
  if (!isAddress(text)) return 'One of the characters is wrong. Please copy the address again.';
  if (isAddressEqual(text, own)) return 'This is your own address.';
  if (isAddressEqual(text, deployment!.netroom)) return 'This is the Netroom contract.';
  return undefined;
}

function useAddress(own: Address, initial = '') {
  const [text, setText] = useState(initial);
  const plain = text.trim();
  const trouble = plain ? addressTrouble(plain, own) : undefined;
  return { text, setText, trouble, address: plain && !trouble ? getAddress(plain) : undefined };
}

function AddressField({ id, label, hint, field, disabled }: { id: string; label: string; hint: string; field: ReturnType<typeof useAddress>; disabled?: boolean }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        className="mono"
        placeholder="0x…"
        autoComplete="off"
        spellCheck={false}
        value={field.text}
        disabled={disabled}
        aria-invalid={Boolean(field.trouble)}
        aria-describedby={`${id}-hint`}
        onChange={(event) => field.setText(event.target.value)}
      />
      <span id={`${id}-hint`} className={field.trouble ? 'error' : 'hint'}>
        {field.trouble ?? hint}
      </span>
    </div>
  );
}

/** When a view ends, in seconds since 1970. Zero if there is none. Undefined while we don't know. */
function useExpiry(owner: Address | undefined, auditor: Address | undefined) {
  const [expiry, setExpiry] = useState<bigint>();
  const [problem, setProblem] = useState<Problem>();

  const refresh = useCallback(async () => {
    if (!owner || !auditor) return;
    try {
      setExpiry(await viewExpiry(owner, auditor));
      setProblem(undefined);
    } catch (error) {
      setProblem(explain(error));
    }
  }, [owner, auditor]);

  useEffect(() => {
    setExpiry(undefined);
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 10_000);
    return () => clearInterval(timer);
  }, [refresh]);

  return { expiry, problem, refresh };
}

function Copy({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(text).then(() => setCopied(true), () => undefined);
  return (
    <button className="button compact plain" onClick={() => void copy()}>
      {copied ? 'Copied' : label}
    </button>
  );
}

// ------------------------------------------------------------------------------------------------
// A member gives a view
// ------------------------------------------------------------------------------------------------

const LENGTHS = { '1': '1 day', '7': '7 days', '30': '30 days' };
type Length = keyof typeof LENGTHS;

const SAVED = 'netroom.views';

/** Whom this wallet gave a view, as far as this browser knows. The chain has no list that can be read. */
function savedAuditors(owner: Address): Address[] {
  try {
    const all = JSON.parse(localStorage.getItem(SAVED) ?? '{}') as Record<string, Address[]>;
    return (all[owner] ?? []).filter((address) => isAddress(address));
  } catch {
    return [];
  }
}

function saveAuditors(owner: Address, auditors: Address[]) {
  try {
    const all = JSON.parse(localStorage.getItem(SAVED) ?? '{}') as Record<string, Address[]>;
    localStorage.setItem(SAVED, JSON.stringify({ ...all, [owner]: auditors.slice(0, 10) }));
  } catch {
    /* the list lasts as long as the page */
  }
}

function Give({ wallet }: { wallet: Wallet }) {
  const field = useAddress(wallet.address);
  const [length, setLength] = useState<Length>('7');
  const [auditors, setAuditors] = useState(() => savedAuditors(wallet.address));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  /** Goes up after every grant, so that the list reads the new end date. */
  const [round, setRound] = useState(0);

  const give = async (auditor: Address) => {
    setBusy(true);
    setProblem(undefined);
    try {
      if (wallet.kind === 'guest') await ensureGas(wallet);
      await giveView(wallet, auditor, new Date(Date.now() + Number(length) * DAY));
      const next = [auditor, ...auditors.filter((a) => a !== auditor)];
      saveAuditors(wallet.address, next);
      setAuditors(next);
      setRound((n) => n + 1);
      field.setText('');
    } catch (error) {
      setProblem(explainView(error));
    } finally {
      setBusy(false);
    }
  };

  // An address that is typed in but not in the list may still have a view, given from another browser.
  const typed = field.address && !auditors.includes(field.address) ? field.address : undefined;

  return (
    <div className="two">
      <div className="stack wide">
        <AddressField id="auditor" label="Auditor's address" hint="Ask your auditor for it. Whoever holds that wallet can read your lines." field={field} disabled={busy} />
        <div className="field">
          <span className="label">For how long</span>
          <div>
            <Segments label="For how long" value={length} onChange={setLength} options={Object.entries(LENGTHS).map(([value, label]) => ({ value: value as Length, label }))} />
          </div>
        </div>
        <div className="actions">
          <button className="button" disabled={busy || !field.address} onClick={() => void give(field.address!)}>
            <Busy busy={busy} label="Giving the view…">
              Let this address read my lines
            </Busy>
          </button>
        </div>
        <ProblemNote problem={problem} />
        {(typed || auditors.length > 0) && (
          <div className="stack">
            <h3>Views you gave</h3>
            <ul className="list">
              {typed && <View key={typed} wallet={wallet} auditor={typed} />}
              {auditors.map((auditor) => (
                <View key={`${auditor}-${round}`} wallet={wallet} auditor={auditor} />
              ))}
            </ul>
            <p className="small muted">This browser remembers the addresses. If you gave a view from another browser, type the address above to see it here.</p>
          </div>
        )}
      </div>
      <Covers />
    </div>
  );
}

/** One view, with its end date and the button that ends it early. */
function View({ wallet, auditor }: { wallet: Wallet; auditor: Address }) {
  const { expiry, problem: readProblem, refresh } = useExpiry(wallet.address, auditor);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const active = expiry !== undefined && isActive(expiry);

  const end = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      await endView(wallet, auditor);
      await refresh();
    } catch (error) {
      setProblem(explainView(error));
    } finally {
      setBusy(false);
    }
  };

  let status: ReactNode = <Spinner />;
  if (expiry !== undefined) status = active ? `Can read your lines until ${until(expiry)}` : expiry === 0n ? 'Cannot read your lines' : `Could read your lines until ${until(expiry)}`;
  else if (readProblem) status = 'We could not look up this view.';

  return (
    <li className="stack">
      <div className="view-row">
        <div>
          <div className="mono small">{auditor}</div>
          <div className="small muted">{status}</div>
        </div>
        {active && (
          <button className="button compact plain" disabled={busy} onClick={() => void end()}>
            <Busy busy={busy} label="Ending…">
              End now
            </Busy>
          </button>
        )}
      </div>
      {active && (
        <div className="actions small">
          <Copy text={`${window.location.origin}/auditor?member=${wallet.address}`} label="Copy a link for this auditor" />
        </div>
      )}
      <ProblemNote problem={problem ?? readProblem} />
    </li>
  );
}

function Covers() {
  return (
    <div className="stack">
      <h3>What the auditor can read</h3>
      <ul className="list">
        <li>Everything this wallet may read in the Netroom contract: what you owe, what you are owed, your net amount, what you paid in and got out, and, if you paid in full yourself, who did not.</li>
        <li>In all your rooms, past and future, until the view ends. You cannot pick a single room.</li>
      </ul>
      <h3>What it does not cover</h3>
      <ul className="list">
        <li>Lines between other members. You cannot read those yourself.</li>
        <li>Your cUSDC balance. That is kept by another contract, and this page does not share it.</li>
        <li>Paying, entering debts or anything else in your name. The auditor can only read.</li>
      </ul>
      <p className="small muted">
        Ending a view stops new reads, usually within seconds. It cannot make someone forget what they have already read. The view itself is public: anyone can see which address you gave it
        to and until when, but not what the auditor reads.
      </p>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
// The auditor reads
// ------------------------------------------------------------------------------------------------

function Read({ wallet }: { wallet: Wallet }) {
  const field = useAddress(wallet.address, linkedMember());
  const member = field.address;
  const { expiry, problem, refresh } = useExpiry(member, wallet.address);
  const active = expiry !== undefined && isActive(expiry);

  return (
    <>
      <div style={{ maxWidth: 640 }}>
        <AddressField id="member" label="Member's address" hint="The address of the firm whose lines you want to read." field={field} />
      </div>
      {!member && (
        <div className="stack" style={{ maxWidth: 640 }}>
          <p>Before you can read anything, the member has to let your address in. This is your address:</p>
          <div className="actions">
            <span className="mono small" style={{ overflowWrap: 'anywhere' }}>
              {wallet.address}
            </span>
            <Copy text={wallet.address} label="Copy" />
          </div>
        </div>
      )}
      {member && expiry === undefined && (problem ? <ProblemNote problem={problem} onRetry={() => void refresh()} /> : <Spinner />)}
      {member && expiry !== undefined && (
        <div className={`notice ${active ? 'good' : 'bad'}`} role="status" style={{ maxWidth: 640 }}>
          {active ? (
            <strong>You can read this member's lines until {until(expiry)}.</strong>
          ) : (
            <>
              <strong>{expiry === 0n ? 'You cannot read this member\'s lines.' : `Your view ended on ${until(expiry)}.`}</strong>
              <span className="muted">
                {expiry === 0n ? 'The member has not let your address in, or has ended the view.' : 'Ask the member to give it again.'} Your address is{' '}
                <span className="mono" style={{ overflowWrap: 'anywhere' }}>
                  {wallet.address}
                </span>
              </span>
            </>
          )}
        </div>
      )}
      {member && active && <MemberRooms key={member} wallet={wallet} member={member} onRefused={refresh} />}
    </>
  );
}

function MemberRooms({ wallet, member, onRefused }: { wallet: Wallet; member: Address; onRefused: () => Promise<void> }) {
  const [ids, setIds] = useState<readonly bigint[]>();
  const [id, setId] = useState<bigint>();
  const [problem, setProblem] = useState<Problem>();

  const load = useCallback(async () => {
    setProblem(undefined);
    try {
      const found = await roomsOf(member);
      setIds(found);
      setId((now) => now ?? found[0]);
    } catch (error) {
      setProblem(explain(error));
    }
  }, [member]);
  useEffect(() => void load(), [load]);

  if (problem) return <ProblemNote problem={problem} onRetry={() => void load()} />;
  if (!ids) return <Spinner />;
  if (!ids.length) return <p>This address is not a member of any room.</p>;
  return (
    <>
      <div className="field" style={{ maxWidth: 260 }}>
        <label htmlFor="room">Room</label>
        <select id="room" value={id?.toString()} onChange={(event) => setId(BigInt(event.target.value))}>
          {ids.map((room) => (
            <option key={room.toString()} value={room.toString()}>
              Room {room.toString()}
            </option>
          ))}
        </select>
      </div>
      {id !== undefined && <MemberRoom key={id.toString()} wallet={wallet} member={member} id={id} onRefused={onRefused} />}
    </>
  );
}

function MemberRoom({ wallet, member, id, onRefused }: { wallet: Wallet; member: Address; id: bigint; onRefused: () => Promise<void> }) {
  const { nameOf } = useSession();
  const { room, problem: roomProblem, refresh } = useRoom(id, 8_000);
  const [clear, setClear] = useState<ClearMap>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const names = useMemo(() => room?.members.map(nameOf) ?? [], [room, nameOf]);

  if (!room) return roomProblem ? <ProblemNote problem={roomProblem} onRetry={() => void refresh()} /> : <Spinner />;
  const seat = room.members.findIndex((m) => isAddressEqual(m, member));
  const handles = readableBy(room, seat);
  const unread = handles.filter((handle) => clear[handle] === undefined);

  const read = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      setClear(await readAsAuditor(wallet, member, handles));
    } catch (error) {
      setProblem(explainView(error));
      await onRefused();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack wide">
      <div className="stack">
        <h2>
          Room {id.toString()}, as <span className="whole">{names[seat]}</span> sees it
        </h2>
        {room.practice && <p className="muted">This is a practice room with practice firms and test money.</p>}
        {handles.length === 0 ? (
          <p>Nobody has entered anything in this room yet.</p>
        ) : (
          unread.length > 0 && (
            <>
              <div className="actions">
                <button className="button" disabled={busy} onClick={() => void read()}>
                  <Busy busy={busy} label="Reading…">
                    Read this member's lines
                  </Busy>
                </button>
                <span className="small muted">One signature the first time, no fee.</span>
              </div>
              {busy && (
                <p className="small muted" role="status">
                  Asking Zama's network to open these lines for you. If the view was given a moment ago, this can take up to a minute, because Zama's network has to hear about it first.
                </p>
              )}
            </>
          )
        )}
        <ProblemNote problem={problem} />
      </div>
      <div className="check-section">
        <DebtBook room={room} names={names} open={{ seat, clear }} />
        <p className="small muted">You see the row and the column of {names[seat]}. The rest belongs to other members and stays sealed for you.</p>
      </div>
      <Summary room={room} names={names} seat={seat} clear={clear} />
    </div>
  );
}

function Summary({ room, names, seat, clear }: { room: Room; names: string[]; seat: number; clear: ClearMap }) {
  const own = room.seats[seat];
  const others = room.members.map((_, i) => i).filter((i) => i !== seat);
  const owes = sumOf(clear, others.map((i) => room.lines[seat][i]));
  const owed = sumOf(clear, others.map((i) => room.lines[i][seat]));
  const net = owes !== undefined && owed !== undefined ? owed - owes : undefined;
  const settled = room.stage === 'closed' ? asFlag(clear, room.settledOk) : undefined;
  return (
    <div className="stack" style={{ maxWidth: 560 }}>
      <h3>In total</h3>
      <div>
        <Total label="It owed the others" value={owes} />
        <Total label="The others owed it" value={owed} />
        <div className="sum-line">
          <span>{net === undefined ? 'Its net amount' : net > 0n ? 'It was due' : net < 0n ? 'It had to pay' : 'It came out even'}</span>
          {net === undefined ? <Sealed /> : <Amount value={net < 0n ? -net : net} tone={net > 0n ? 'in' : net < 0n ? 'out' : undefined} fresh />}
        </div>
        <Total label="It paid in" value={asAmount(clear, own.paidIn)} handle={own.paidIn} />
        <Total label="It was paid out" value={asAmount(clear, own.paidOut)} handle={own.paidOut} />
      </div>
      {settled !== undefined && (
        <p>
          {settled
            ? 'The room settled, so all of these debts are paid.'
            : `The room did not settle, because ${whoWasShort(room, names, seat, clear)} did not pay in full. Everyone got back what they had paid in.`}
        </p>
      )}
      <p>
        <Link href={`/check/${room.id}`}>See the public side of this room</Link>
      </p>
    </div>
  );
}

/** A member that paid in full can read who did not. A member that was short itself only knows about itself. */
function whoWasShort(room: Room, names: string[], seat: number, clear: ClearMap): string {
  if (asFlag(clear, room.seats[seat].ok) === false) return names[seat];
  const short = shortSeats(asAmount(clear, room.seats[seat].whoPaid), room.members.length);
  return short?.map((i) => names[i]).join(' and ') || 'at least one member';
}

function Total({ label, value, handle }: { label: string; value?: bigint; handle?: Hex }) {
  return (
    <div className="sum-line">
      <span>{label}</span>
      {value !== undefined ? <Amount value={value} fresh /> : handle && isEmpty(handle) ? <span className="muted">not yet</span> : <Sealed />}
    </div>
  );
}

/** The sum, once every line in it has been read. A line that was not entered yet counts as missing. */
function sumOf(clear: ClearMap, handles: Hex[]): bigint | undefined {
  const values = handles.map((handle) => asAmount(clear, handle));
  return values.every((value) => value !== undefined) ? (values as bigint[]).reduce((a, b) => a + b, 0n) : undefined;
}
