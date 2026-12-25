import { useEffect, useState } from 'react';
import type { Room } from '../../chain/netroom';
import { Amount, TxLink } from '../../ui/bits';
import { closingTransaction, download, statementCsv } from './statement';
import type { MyBook } from './useMyBook';

const signed = (value: bigint) => (value === 0n ? undefined : value > 0n ? ('in' as const) : ('out' as const));

/** What this member settled, from the lines it can read. Made in the browser and never sent anywhere. */
export function Statement({ room, seat, names, book }: { room: Room; seat: number; names: string[]; book: MyBook }) {
  const [tx, setTx] = useState<string>();
  useEffect(() => {
    let current = true;
    void closingTransaction(room).then((hash) => current && setTx(hash));
    return () => void (current = false);
  }, [room.id]);

  if (book.owes === undefined || book.owed === undefined) return null;
  const lines = room.members.flatMap((address, i) => (i === seat ? [] : [{ name: names[i], address, youOwe: book.debts[i]!, owesYou: book.claims[i]! }]));
  const net = book.owed - book.owes;

  return (
    <div className="stack">
      <h3>Your statement</h3>
      <table className="book statement">
        <thead>
          <tr>
            <th scope="col">Member</th>
            <th scope="col">You owed</th>
            <th scope="col">Owed you</th>
            <th scope="col">Net</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.address}>
              <th scope="row">{line.name}</th>
              <td>
                <Amount value={line.youOwe} />
              </td>
              <td>
                <Amount value={line.owesYou} />
              </td>
              <td>
                <Amount value={line.owesYou - line.youOwe} />
              </td>
            </tr>
          ))}
          <tr className="statement-total">
            <th scope="row">Total</th>
            <td>
              <Amount value={book.owes} />
            </td>
            <td>
              <Amount value={book.owed} />
            </td>
            <td>
              <Amount value={net} tone={signed(net)} />
            </td>
          </tr>
        </tbody>
      </table>
      <p className="small muted">
        Settled in block {room.closedBlock}
        {tx && (
          <>
            , transaction <TxLink hash={tx} />
          </>
        )}
        .
      </p>
      <div className="actions">
        <button className="button plain" onClick={() => download(statementCsv(room, lines, tx), `netroom-room-${room.id}-statement.csv`)}>
          Download my statement (CSV)
        </button>
      </div>
      <p className="tiny muted">The file is made in this browser from the lines you can read. It shows your amounts in plain numbers, so share it with care.</p>
    </div>
  );
}
