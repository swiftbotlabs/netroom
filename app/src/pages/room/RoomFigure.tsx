import { useEffect, useState } from 'react';
import type { Room } from '../../chain/netroom';
import { money } from '../../lib/money';
import { Table, type Debt } from '../../ui/Table';
import type { MyBook } from './useMyBook';

/** Seven or more seats leave little room for each name. The full names are in the list of members. */
const fit = (name: string, size: number) => (size > 6 && name.length > 13 ? `${name.slice(0, 12).trimEnd()}…` : name);

/** The round table. Without a `book`, or when looking as an outsider, every amount is sealed. */
export function RoomFigure({ room, names, seat, book, settled }: { room: Room; names: string[]; seat?: number; book?: MyBook; settled?: boolean }) {
  const [shape, setShape] = useState<'debts' | 'net'>('debts');
  useEffect(() => setShape(settled ? 'net' : 'debts'), [settled]);

  const amountOf = (from: number, to: number) => (from === seat ? book?.debts[to] : to === seat ? book?.claims[from] : undefined);
  const debts: Debt[] = room.members.flatMap((_, from) =>
    room.members.flatMap((_, to) => (from === to || !room.submitted[from] ? [] : [{ from, to, amount: amountOf(from, to) }])),
  );
  const totals = room.totals?.settled ? room.totals : undefined;

  return (
    <figure className="table-figure">
      <Table
        names={names.map((name) => fit(name, names.length))}
        debts={debts}
        nets={room.members.map((_, i) => ({ amount: i === seat ? book?.net : undefined }))}
        view={shape}
        you={seat}
        notes={room.members.map((_, i) => (room.funded[i] ? 'paid in' : room.submitted[i] ? 'debts entered' : 'not yet'))}
        centre={totals && { big: money(totals.net), small: 'paid in total' }}
        description={`${names.length} members around a table. ${shape === 'debts' ? `${debts.length} encrypted debts between them.` : 'One payment per member.'}`}
      />
      <figcaption className="cap">
        <span>
          <span className="sealed">sealed</span> {book ? 'You cannot read this, and neither can we.' : 'This is all that an outsider can see.'}
        </span>
        {settled && (
          <button className="button compact on-ink" onClick={() => setShape(shape === 'net' ? 'debts' : 'net')}>
            {shape === 'net' ? 'Show every debt' : 'Show one payment each'}
          </button>
        )}
      </figcaption>
    </figure>
  );
}
