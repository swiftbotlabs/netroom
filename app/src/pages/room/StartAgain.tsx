import { useState } from 'react';
import type { Room } from '../../chain/netroom';
import { rerun } from '../../chain/netroom';
import { publicClient, type Wallet } from '../../chain/wallet';
import { go } from '../../lib/router';
import { Busy, Segments } from '../../ui/bits';
import { MIN_MEMBERS, MIN_TO_PUBLISH } from './openRules';
import { WINDOWS, type Window } from './parts';
import type { Steps } from './useSteps';
import { count, listNames } from './words';

interface Props {
  room: Room;
  names: string[];
  seat: number;
  wallet: Wallet;
  steps: Steps;
  /** Seats that held the room up. They start unticked if enough members remain. */
  heldUp: number[];
}

/** Carries the room over to a new one, with the members who stay. Their debts are copied, still encrypted. */
export function StartAgain({ room, names, seat, wallet, steps, heldUp }: Props) {
  const { busy, step, run, gas } = steps;
  const [length, setLength] = useState<Window>('86400');
  const suggested = room.members.map((_, i) => i === seat || !heldUp.includes(i));
  const [chosen, setChosen] = useState<boolean[]>();
  const keep = chosen ?? (count(suggested) >= MIN_MEMBERS ? suggested : room.members.map(() => true));

  const staying = count(keep);
  const left = listNames(names.filter((_, i) => !keep[i]));
  const label = left ? `Settle without ${left}` : 'Start again with everyone';

  const start = () =>
    run('rerun', async () => {
      await gas(wallet);
      const { timestamp } = await publicClient.getBlock();
      const next = await step(left ? `Starting again without ${left}` : 'Starting again with everyone', () => rerun(wallet, room.id, keep, Number(timestamp) + Number(length)));
      go(`/room/${next.id}`);
    });

  return (
    <div className="stack">
      <h3>Start again</h3>
      <p>
        Nobody has to enter anything twice. The debts between the members who stay are carried over, still encrypted. Everyone checks and pays in again.
      </p>
      <fieldset disabled={Boolean(busy)} className="keep">
        <legend>Who stays?</legend>
        {names.map((name, i) => (
          <label className="check" key={i}>
            <input type="checkbox" checked={keep[i]} disabled={i === seat} onChange={(event) => setChosen(keep.map((kept, j) => (j === i ? event.target.checked : kept)))} />
            <span>
              {name}
              {i === seat && <span className="muted small"> stay in any case</span>}
              {heldUp.includes(i) && i !== seat && <span className="muted small"> {room.stage === 'unwound' ? 'had not paid in' : 'was short'}</span>}
            </span>
          </label>
        ))}
      </fieldset>
      {staying < MIN_MEMBERS && <p className="row-problem">At least 3 members have to stay.</p>}
      {left && staying >= MIN_MEMBERS && <p className="small muted">What {left} owes and is owed stays open. You settle that outside this room.</p>}
      {room.publishTotals && staying >= MIN_MEMBERS && (
        <p className="small muted">
          {staying < MIN_TO_PUBLISH
            ? 'With 3 members the totals are not published, because they would say too much.'
            : `The new room publishes its two totals as well. They are then about these ${staying} members only.`}
        </p>
      )}
      <p className="small muted">
        Everyone can see that this room was started again and who is in the new one{left && `, and will guess that it failed because of ${left}`}. If you mind that, open a new room
        instead and enter the debts again.
      </p>
      <Segments label="Time to pay in" value={length} onChange={setLength} options={[...WINDOWS]} />
      <div className="actions">
        <button className="button" disabled={Boolean(busy) || staying < MIN_MEMBERS} onClick={start}>
          <Busy busy={busy === 'rerun'} label="Starting again…">
            {label}
          </Busy>
        </button>
      </div>
    </div>
  );
}
