import { useState } from 'react';
import { deployment } from '../../chain/config';
import { openRoom } from '../../chain/netroom';
import { publicClient, type Wallet } from '../../chain/wallet';
import { hosting, setHosting, type Card, type Invite } from '../../lib/invite';
import { shortAddress } from '../../lib/money';
import { go } from '../../lib/router';
import { useSession } from '../../lib/session';
import { Busy, ProblemNote, Segments } from '../../ui/bits';
import { InviteSeats } from './InviteSeats';
import { fingerprint, tidyNote } from './note';
import { goodRows, isBlank, MAX_MEMBERS, MIN_MEMBERS, MIN_TO_PUBLISH, rowProblem, type Row } from './openRules';
import { CopyButton, Log, WINDOWS, type Window } from './parts';
import { saveNote } from './store';
import { useSteps } from './useSteps';

type Way = 'link' | 'addresses';
const EMPTY: Row = { address: '', name: '' };

export function OpenForm({ wallet }: { wallet: Wallet }) {
  const { saveName } = useSession();
  const { log, busy, problem, step, run, gas } = useSteps();
  const [way, setWay] = useState<Way>('link');
  const [invite, setInvite] = useState<Invite | undefined>(hosting);
  const [guests, setGuests] = useState<Card[]>([]);
  const [rows, setRows] = useState<Row[]>([EMPTY, EMPTY]);
  const [length, setLength] = useState<Window>('86400');
  const [publish, setPublish] = useState(false);
  const [note, setNote] = useState('');

  const change = (index: number, part: Partial<Row>) => setRows((list) => list.map((row, i) => (i === index ? { ...row, ...part } : row)));
  const byLink = way === 'link';
  const problems = byLink ? [] : rows.map((_, i) => rowProblem(rows, i, wallet.address));
  const others = byLink ? guests : goodRows(rows, wallet.address);
  const size = others.length + 1;
  const mayPublish = size >= MIN_TO_PUBLISH;
  const missing = MIN_MEMBERS - size;

  const open = () =>
    run('open', async () => {
      await gas(wallet);
      const { timestamp } = await publicClient.getBlock();
      const deadline = Number(timestamp) + Number(length);
      const members = [wallet.address, ...others.map((other) => other.address)];
      const { id } = await step('Opening the room', () => openRoom(wallet, members, deadline, publish && mayPublish, fingerprint(note)));
      others.forEach((other) => other.name && saveName(other.address, other.name));
      setHosting(undefined);
      if (tidyNote(note)) saveNote(id, tidyNote(note));
      go(`/room/${id}`);
    });

  return (
    <form
      className="stack open-form"
      onSubmit={(event) => {
        event.preventDefault();
        void open();
      }}
    >
      <fieldset disabled={Boolean(busy)}>
        <legend>Who owes each other?</legend>
        <Segments
          label="How the other firms get a seat"
          value={way}
          onChange={setWay}
          options={[
            { value: 'link', label: 'Send them a link' },
            { value: 'addresses', label: 'Type their addresses' },
          ]}
        />
        {byLink ? (
          <InviteSeats wallet={wallet} invite={invite} onInvite={setInvite} others={guests} onOthers={setGuests} />
        ) : (
          <>
            <p className="small muted">3 to 10 members, you included. Being listed commits nobody to anything. The addresses are public on chain.</p>
            <ol className="member-rows">
              <li>
                <span className="member-n">1</span>
                <span className="member-you">
                  You <span className="mono small muted">{shortAddress(wallet.address)}</span>
                </span>
              </li>
              {rows.map((row, i) => (
                <li key={i} className={rows.length > MIN_MEMBERS - 1 ? 'removable' : undefined}>
                  <span className="member-n">{i + 2}</span>
                  <div className="field">
                    <input
                      type="text"
                      className="mono"
                      aria-label={`Address of member ${i + 2}`}
                      aria-invalid={Boolean(problems[i])}
                      aria-describedby={problems[i] ? `member-problem-${i}` : undefined}
                      placeholder="0x… address"
                      spellCheck={false}
                      autoComplete="off"
                      autoCapitalize="off"
                      value={row.address}
                      onChange={(event) => change(i, { address: event.target.value })}
                    />
                  </div>
                  <div className="field">
                    <input
                      type="text"
                      aria-label={`Name of member ${i + 2}`}
                      placeholder="Name"
                      maxLength={24}
                      autoComplete="off"
                      value={row.name}
                      onChange={(event) => change(i, { name: event.target.value })}
                    />
                  </div>
                  {rows.length > MIN_MEMBERS - 1 && (
                    <button type="button" className="link-button small" aria-label={`Remove member ${i + 2}`} onClick={() => setRows((list) => list.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  )}
                  {problems[i] && (
                    <p className="row-problem" id={`member-problem-${i}`} role="status">
                      {problems[i]}
                    </p>
                  )}
                </li>
              ))}
            </ol>
            {rows.length < MAX_MEMBERS - 1 && (
              <p>
                <button type="button" className="button plain compact" onClick={() => setRows((list) => [...list, EMPTY])}>
                  Add a member
                </button>
              </p>
            )}
            <p className="small muted">Names are saved in this browser only. We never send them anywhere, so each member gives the others their own names.</p>
          </>
        )}
      </fieldset>

      <details className="room-settings">
        <summary>
          Settings: {WINDOWS.find((window) => window.value === length)!.label} to pay in, {publish && mayPublish ? 'the two totals become public' : 'nothing becomes public'}
        </summary>
        <fieldset disabled={Boolean(busy)}>
          <legend>Time to enter debts and pay in</legend>
          <Segments label="Time to enter debts and pay in" value={length} onChange={setLength} options={[...WINDOWS]} />
          <p className="small muted">If somebody has not paid in by then, the room cannot settle and everyone's money can be sent back.</p>
        </fieldset>

        <fieldset disabled={Boolean(busy)}>
          <legend>What this covers (optional)</legend>
          <div className="field">
            <textarea aria-label="What this covers" rows={3} maxLength={2000} placeholder="Open invoices between us up to 30 November" value={note} onChange={(event) => setNote(event.target.value)} />
            <span className="hint">
              Only a fingerprint of this text goes on chain, so send the text itself to the members. Leave amounts out of it: a short text can be guessed from its fingerprint.
            </span>
          </div>
          {tidyNote(note) && (
            <p>
              <CopyButton text={tidyNote(note)} label="Copy the text" />
            </p>
          )}
        </fieldset>

        <fieldset disabled={Boolean(busy)}>
          <legend>After it settles</legend>
          <label className="check">
            <input type="checkbox" checked={publish && mayPublish} disabled={!mayPublish} onChange={(event) => setPublish(event.target.checked)} />
            <span>
              Publish the two totals when it settles
              <span className="small muted block">
                {mayPublish
                  ? 'Everyone could then see how much was owed in total and how much had to be paid. Members who put their numbers together can work out more from that, so only publish among firms you know. This cannot be changed later.'
                  : 'Needs 4 or more members. With 3, the total would tell each member what the other two owe each other.'}
              </span>
            </span>
          </label>
        </fieldset>
      </details>

      <div className="actions">
        <button className="button" disabled={Boolean(busy) || !deployment || missing > 0 || problems.some(Boolean)}>
          <Busy busy={busy === 'open'} label="Opening the room…">
            {missing > 0 ? 'Open the room' : `Open the room with ${size} members`}
          </Busy>
        </button>
        {!busy && (missing > 0 || problems.some(Boolean)) && (
          <span className="small muted">
            {problems.some(Boolean)
              ? 'Fix the marked row first.'
              : byLink
                ? `${missing === 1 ? 'One more firm has' : 'At least two firms have'} to join first.`
                : `Add ${missing === 1 ? 'one more member' : 'at least two other members'}.`}
          </span>
        )}
      </div>
      <Log lines={log} />
      <ProblemNote problem={problem} />
      {!busy && !byLink && rows.some(isBlank) && missing <= 0 && <p className="tiny muted">Empty rows are left out.</p>}
    </form>
  );
}
