import { useEffect, useState } from 'react';
import { isAddressEqual } from 'viem';
import { newStandIn, type Wallet } from '../../chain/wallet';
import { inviteUrl, NAME_LENGTH, newInvite, setHosting, sit, type Card, type Invite } from '../../lib/invite';
import { shortAddress } from '../../lib/money';
import { useTable } from '../../lib/useTable';
import { Busy, ProblemNote, Spinner } from '../../ui/bits';
import { QrCode } from '../../ui/QrCode';
import { CopyButton } from './parts';

const PRACTICE = 'Practice firm';

interface Props {
  wallet: Wallet;
  invite?: Invite;
  onInvite: (invite?: Invite) => void;
  /** The firms that sit at the table, without this one. */
  others: Card[];
  onOthers: (others: Card[]) => void;
}

/** Fills the seats of a new room with whoever opens a link. */
export function InviteSeats({ wallet, invite, onInvite, others, onOthers }: Props) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [removed, setRemoved] = useState<string[]>([]);
  const table = useTable(invite);

  const { cards } = table;
  useEffect(() => {
    if (cards) onOthers(cards.filter((card) => !isAddressEqual(card.address, wallet.address) && !removed.includes(card.address)));
  }, [cards, removed, wallet.address, onOthers]);

  const make = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const made = await newInvite();
      await sit(made, { address: wallet.address, name, host: true });
      setHosting(made);
      setRemoved([]);
      onInvite(made);
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const addPracticeFirm = async () => {
    if (!invite) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const n = others.filter((card) => card.name.startsWith(PRACTICE)).length + 1;
      table.setCards(await sit(invite, { address: newStandIn().address, name: n > 1 ? `${PRACTICE} ${n}` : PRACTICE }, true));
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const drop = () => {
    setHosting(undefined);
    onOthers([]);
    onInvite(undefined);
  };

  if (!invite || table.problem?.gone) {
    return (
      <div className="stack invite">
        {invite && <ProblemNote problem={table.problem && { title: table.problem.message }} />}
        <p className="small muted">Send one link to every firm. Each opens it on its own phone or computer, no wallet needed, and takes a seat.</p>
        <div className="field">
          <label htmlFor="host-name">Your firm</label>
          <input
            id="host-name"
            type="text"
            maxLength={NAME_LENGTH}
            autoComplete="organization"
            placeholder="Northside Bakery"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (name.trim() && !busy) void make();
            }}
          />
        </div>
        <div className="actions">
          <button type="button" className="button" disabled={busy || !name.trim()} onClick={() => void make()}>
            <Busy busy={busy} label="Making the link…">
              Make the link
            </Busy>
          </button>
        </div>
        <ProblemNote problem={problem ? { title: problem } : undefined} />
      </div>
    );
  }

  const url = inviteUrl(invite);
  return (
    <div className="stack invite">
      <div className="invite-link">
        <QrCode text={url} label="The invite link as a code for a phone camera" />
        <div className="stack">
          <p>
            <strong>Send this link to the other firms,</strong> or let them point a phone at the code.
          </p>
          <p className="mono tiny invite-url" data-testid="invite-url">
            {url}
          </p>
          <div className="actions">
            <CopyButton text={url} label="Copy the link" className="button compact" />
            {'share' in navigator && (
              <button type="button" className="button plain compact" onClick={() => void navigator.share({ title: 'Netroom', url }).catch(() => undefined)}>
                Share
              </button>
            )}
          </div>
        </div>
      </div>
      <ol className="seats" aria-live="polite">
        <li>
          <span className="member-n">1</span>
          <strong>You</strong>
          <span className="mono small muted">{shortAddress(wallet.address)}</span>
        </li>
        {others.map((card, i) => (
          <li key={card.address} className="arrived">
            <span className="member-n">{i + 2}</span>
            <strong>{card.name || 'No name'}</strong>
            <span className="mono small muted">{shortAddress(card.address)}</span>
            <button type="button" className="link-button small" aria-label={`Remove ${card.name || card.address}`} onClick={() => setRemoved((list) => [...list, card.address])}>
              Remove
            </button>
          </li>
        ))}
        <li className="waiting">
          <span className="member-n">
            <Spinner />
          </span>
          <span className="muted">{others.length < 2 ? `Waiting for ${others.length ? 'one more firm' : 'at least two firms'}` : 'Anyone else can still join'}</span>
          {others.length < 9 && (
            <button type="button" className="link-button small" disabled={busy} onClick={() => void addPracticeFirm()}>
              Add a practice firm
            </button>
          )}
        </li>
      </ol>
      {others.some((card) => card.name.startsWith(PRACTICE)) && (
        <p className="small muted">This browser plays the practice firm: it enters made-up debts and pays in after you. Keep the room open until then.</p>
      )}
      <ProblemNote problem={problem ? { title: problem } : undefined} />
      <p className="small muted">
        The names and addresses are encrypted with a key that is only in the link. We can't read them or slip in another firm. The link works for one day.{' '}
        <button type="button" className="link-button" onClick={drop}>
          Start over
        </button>
      </p>
      {!table.problem?.gone && <ProblemNote problem={table.problem && { title: table.problem.message }} />}
    </div>
  );
}
