import { useState } from 'react';
import type { Room } from '../../chain/netroom';
import { money, parseMoney } from '../../lib/money';
import { Amount, Busy } from '../../ui/bits';

/** The contract cuts a single debt to 2^56 units (`MAX_LINE`), so a bigger one is refused here instead. */
const MAX_LINE = 2n ** 56n;
const plainText = (value?: bigint) => (value === undefined || value === 0n ? '' : money(value));

function amountProblem(text: string): string | undefined {
  const amount = parseMoney(text);
  if (amount === undefined) return 'Write an amount like 1,250 or 1250.50.';
  return amount > MAX_LINE ? `One debt can be at most ${money(72_000_000_000_000_000n)}.` : undefined;
}

export function EnterDebts({
  room,
  seat,
  names,
  before,
  busy,
  onSubmit,
  onCancel,
}: {
  room: Room;
  seat: number;
  names: string[];
  /** The amounts entered earlier, when this is a change. */
  before?: (bigint | undefined)[];
  busy?: string;
  onSubmit: (amounts: bigint[]) => void;
  onCancel?: () => void;
}) {
  const others = room.members.map((_, i) => i).filter((i) => i !== seat);
  const [texts, setTexts] = useState(() => others.map((i) => plainText(before?.[i])));
  const problems = texts.map(amountProblem);
  const amounts = texts.map(parseMoney);
  const good = problems.every((p) => p === undefined);
  const forgotten = before?.some((value) => value === undefined);

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (good && !busy) onSubmit(amounts as bigint[]);
      }}
    >
      {before ? (
        <p>
          This replaces your whole row. Everyone can see that you changed it, and members who have already looked have to look again before they pay in. The member on the other side
          of a debt can still read the amount you entered before.
          {forgotten && ' Your earlier amounts have not been read, so enter all of them again.'}
        </p>
      ) : (
        <p>What do you owe each member, in cUSDC? Leave a box empty if you owe nothing. Zeros are encrypted too, so nobody can tell whom you don't owe.</p>
      )}
      <div>
        {others.map((i, k) => (
          <div className="owe-row" key={i}>
            <label htmlFor={`owe-${i}`}>{names[i]}</label>
            <input
              id={`owe-${i}`}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={texts[k]}
              disabled={Boolean(busy)}
              aria-invalid={Boolean(problems[k])}
              aria-describedby={problems[k] ? `owe-problem-${i}` : undefined}
              onChange={(event) => setTexts((list) => list.map((text, j) => (j === k ? event.target.value : text)))}
            />
            {problems[k] && (
              <p className="row-problem" id={`owe-problem-${i}`} role="status">
                {problems[k]}
              </p>
            )}
          </div>
        ))}
        <div className="sum-line total">
          <span>You owe in total</span>
          {good ? <Amount value={(amounts as bigint[]).reduce((a, b) => a + b, 0n)} /> : <span>?</span>}
        </div>
      </div>
      <div className="actions">
        <button className="button" disabled={Boolean(busy) || !good}>
          <Busy busy={busy === 'enter'} label="Sealing…">
            {before ? 'Encrypt and replace my row' : 'Encrypt and submit'}
          </Busy>
        </button>
        {onCancel && (
          <button type="button" className="button plain" disabled={Boolean(busy)} onClick={onCancel}>
            Keep it as it was
          </button>
        )}
      </div>
    </form>
  );
}
