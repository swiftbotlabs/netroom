import { useState } from 'react';
import { zeroHash } from 'viem';
import type { Room } from '../../chain/netroom';
import { fingerprint } from './note';
import { CopyButton } from './parts';
import { noteOf } from './store';

/** What the room covers. The chain holds a fingerprint only, so the text is shown to whoever has it. */
export function NoteBox({ room }: { room: Room }) {
  const [text, setText] = useState('');
  if (room.terms === zeroHash || room.practice) return null;
  const saved = noteOf(room.id);
  if (saved && fingerprint(saved) === room.terms) {
    return (
      <section className="stack">
        <h2 className="quiet-h2">What this room covers</h2>
        <p className="note-text">{saved}</p>
        <div className="actions">
          <CopyButton text={saved} label="Copy the text" />
          <span className="small muted">Send it to the members yourself. Only its fingerprint is on chain.</span>
        </div>
      </section>
    );
  }
  const same = text.trim() ? fingerprint(text) === room.terms : undefined;
  return (
    <section className="stack">
      <h2 className="quiet-h2">What this room covers</h2>
      <div className="field">
        <label htmlFor="note-check">Paste the text you were sent</label>
        <textarea id="note-check" rows={3} value={text} onChange={(event) => setText(event.target.value)} aria-invalid={same === false} />
        {same === undefined && <span className="hint">The room carries the fingerprint of a text. Paste yours to see if it is the same one. It stays in this browser.</span>}
        {same === true && (
          <span className="match" role="status">
            This is exactly the text this room was opened with.
          </span>
        )}
        {same === false && (
          <span className="error" role="status">
            This is not the text this room was opened with. Even one different character counts.
          </span>
        )}
      </div>
    </section>
  );
}
