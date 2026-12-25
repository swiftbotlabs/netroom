import { useState } from 'react';
import type { Room } from '../../chain/netroom';
import { unwind } from '../../chain/netroom';
import type { Wallet } from '../../chain/wallet';
import { Busy, Modal } from '../../ui/bits';
import type { Steps } from './useSteps';
import { count } from './words';

/** Ends a room that has not been fully paid in and sends every payment back. Asks first. */
export function CallOff({ room, wallet, steps, refresh, className = 'button plain compact' }: { room: Room; wallet: Wallet; steps: Steps; refresh: () => Promise<unknown>; className?: string }) {
  const [asking, setAsking] = useState(false);
  const { busy, step, run, gas } = steps;
  const paid = count(room.funded);
  const label = paid ? "Get everyone's money back" : 'Call this room off';

  const callOff = () => {
    setAsking(false);
    void run('unwind', async () => {
      await gas(wallet);
      await step(paid ? 'Sending everyone its money back' : 'Calling the room off', () => unwind(wallet, room.id));
      await refresh();
    });
  };

  return (
    <>
      <button className={className} disabled={Boolean(busy)} onClick={() => setAsking(true)}>
        <Busy busy={busy === 'unwind'} label={paid ? 'Sending it back…' : 'Calling it off…'}>
          {label}
        </Busy>
      </button>
      <Modal open={asking} onClose={() => setAsking(false)} title={paid ? "Get everyone's money back?" : 'Call this room off?'}>
        <p>
          {paid
            ? `${paid} of ${room.members.length} members ${paid === 1 ? 'has' : 'have'} paid in. Each gets back exactly what it paid in, in one transaction.`
            : 'Nobody has paid in, so no money moves.'}
        </p>
        <p>This ends the room for all members, and no debt is settled. A member can start again afterwards with the debts that are already entered.</p>
        <button className="button" onClick={callOff}>
          {paid ? 'Yes, end the room and refund everyone' : 'Yes, call it off'}
        </button>
      </Modal>
    </>
  );
}
