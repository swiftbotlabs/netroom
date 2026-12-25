import type { Hex } from 'viem';
import type { ClearMap } from '../chain/fhe';
import type { Room } from '../chain/netroom';
import { asAmount } from '../lib/useRoom';
import { Amount, Sealed } from '../ui/bits';
import './check.css';

interface Props {
  room: Room;
  names: string[];
  /** The member whose lines are open, with the values that were read. Everybody else's lines stay sealed. */
  open?: { seat: number; clear: ClearMap };
}

/** Every debt of a room as a table, one row per firm that owes. */
export function DebtBook({ room, names, open }: Props) {
  const cell = (handle: Hex, debtor: number, creditor: number) => {
    const amount = open && (debtor === open.seat || creditor === open.seat) ? asAmount(open.clear, handle) : undefined;
    if (amount !== undefined) return <Amount value={amount} fresh />;
    return <Sealed handle={handle} />;
  };
  return (
    <div>
      <div className="scroll-x" tabIndex={0} role="region" aria-label="All debts of the room">
        <table className="book debt-book">
          <thead>
            <tr>
              <th scope="col">Who owes</th>
              {names.map((name, i) => (
                <th scope="col" key={i}>
                  to {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {room.lines.map((row, debtor) => (
              <tr key={debtor}>
                <th scope="row">{names[debtor]}</th>
                {row.map((handle, creditor) =>
                  creditor === debtor ? <td key={creditor} className="self" aria-label="itself" /> : <td key={creditor}>{cell(handle, debtor, creditor)}</td>,
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {room.members.length > 3 && <p className="tiny muted slide-hint">Slide the table sideways to see every firm.</p>}
    </div>
  );
}
