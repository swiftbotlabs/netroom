import { useCallback, useEffect, useState } from 'react';
import type { Hex } from 'viem';
import { claimHeld, heldFor, isEmpty } from '../../chain/netroom';
import type { Wallet } from '../../chain/wallet';
import { asAmount, useReader } from '../../lib/useRoom';
import { Amount, Busy, ProblemNote, Sealed } from '../../ui/bits';
import { Log } from './parts';
import { useSteps } from './useSteps';

/** A payout that the token refused to deliver. It waits in the contract, for this wallet only. */
export function HeldPayout({ wallet }: { wallet: Wallet }) {
  const [handle, setHandle] = useState<Hex>();
  const [claimed, setClaimed] = useState(false);
  const { clear, read, busy: reading, problem: readProblem } = useReader(wallet);
  const { log, busy, problem, step, run, gas } = useSteps();

  const refresh = useCallback(() => heldFor(wallet.address).then(setHandle, () => undefined), [wallet.address]);
  useEffect(() => void refresh(), [refresh]);

  const waiting = handle !== undefined && !isEmpty(handle);
  useEffect(() => {
    if (waiting && wallet.kind === 'guest') void read([handle]);
  }, [waiting, handle, wallet.kind, read]);

  if (claimed) return <div className="notice good">Your payout is in your cUSDC balance now.</div>;
  if (!waiting) return null;
  const amount = asAmount(clear, handle);

  const claim = () =>
    run('claim', async () => {
      await gas(wallet);
      await step('Sending the payout to your wallet', () => claimHeld(wallet));
      setClaimed(true);
    });

  return (
    <div className="notice wait held">
      <strong>
        A payout is waiting for you: {amount === undefined ? <Sealed handle={handle} title="Encrypted for you. Not read yet." /> : <Amount value={amount} fresh />} cUSDC
      </strong>
      <span className="muted">When a room closed, the cUSDC contract refused to send this to your wallet, so Netroom kept it for you. Nobody else can take it.</span>
      <span className="actions">
        <button className="button compact" disabled={Boolean(busy)} onClick={claim}>
          <Busy busy={busy === 'claim'} label="Claiming…">
            Claim it
          </Busy>
        </button>
        {amount === undefined && wallet.kind === 'browser' && (
          <button className="button plain compact" disabled={reading} onClick={() => void read([handle])}>
            <Busy busy={reading} label="Reading…">
              Read the amount
            </Busy>
          </button>
        )}
      </span>
      <Log lines={log} />
      <ProblemNote problem={problem ?? readProblem} />
      {problem && !problem.cancelled && <span className="small muted">Your payout is still here. If cUSDC still refuses it, try again later.</span>}
    </div>
  );
}
