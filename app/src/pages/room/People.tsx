import { useState } from 'react';
import type { Address } from 'viem';
import type { Room } from '../../chain/netroom';
import { shortAddress } from '../../lib/money';
import { useSession } from '../../lib/session';
import { AddressLink } from '../../ui/bits';

function statusOf(room: Room, seat: number, settled?: boolean, short?: boolean): { text: string; tone: string } {
  if (room.stage === 'open') {
    if (room.funded[seat]) return short ? { text: 'is short', tone: 'bad' } : { text: 'paid in', tone: 'good' };
    return room.submitted[seat] ? { text: 'debts entered', tone: 'wait' } : { text: 'not yet', tone: '' };
  }
  if (room.stage === 'unwound') return room.funded[seat] ? { text: 'refunded', tone: 'good' } : { text: 'had not paid in', tone: room.funded.some(Boolean) ? 'bad' : '' };
  if (settled) return { text: 'settled', tone: 'good' };
  if (settled === undefined) return { text: 'paid in', tone: 'good' };
  return short ? { text: 'was short', tone: 'bad' } : { text: 'refunded', tone: 'good' };
}

/** Who is in the room and what each has done. Members can name each other, in this browser only. */
export function People({ room, names, seat, settled, shortSeats = [] }: { room: Room; names: string[]; seat?: number; settled?: boolean; shortSeats?: number[] }) {
  const [editing, setEditing] = useState<number>();
  const mayName = seat !== undefined && !room.practice;
  return (
    <section className="stack">
      <h2 className="quiet-h2">Members</h2>
      <ul className="list people">
        {room.members.map((address, i) => {
          const status = statusOf(room, i, settled, shortSeats.includes(i));
          return (
            <li key={address}>
              {editing === i ? (
                <NameForm address={address} name={names[i]} onDone={() => setEditing(undefined)} />
              ) : (
                <>
                  <span className="person">
                    <strong>{names[i]}</strong>
                    {names[i] !== shortAddress(address) && (
                      <span className="muted">
                        <AddressLink address={address} />
                      </span>
                    )}
                    {mayName && i !== seat && (
                      <button className="link-button tiny" onClick={() => setEditing(i)} aria-label={`Name for ${names[i]}`}>
                        {names[i] === shortAddress(address) ? 'Add a name' : 'Rename'}
                      </button>
                    )}
                  </span>
                  <span className={`pill ${status.tone}`}>{status.text}</span>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {mayName && <p className="tiny muted">Names are saved in this browser only. The other members do not see what you call them.</p>}
    </section>
  );
}

function NameForm({ address, name, onDone }: { address: Address; name: string; onDone: () => void }) {
  const { saveName } = useSession();
  const [text, setText] = useState(name === shortAddress(address) ? '' : name);
  return (
    <form
      className="name-form"
      onSubmit={(event) => {
        event.preventDefault();
        saveName(address, text);
        onDone();
      }}
    >
      <div className="field">
        <input type="text" autoFocus maxLength={24} placeholder={shortAddress(address)} aria-label={`Name for ${shortAddress(address)}`} value={text} onChange={(event) => setText(event.target.value)} />
      </div>
      <button className="button compact">Save</button>
      <button type="button" className="link-button small" onClick={onDone}>
        Cancel
      </button>
    </form>
  );
}
