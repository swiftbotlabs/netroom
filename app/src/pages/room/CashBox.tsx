import { useCallback, useEffect, useState } from 'react';
import type { Hex } from 'viem';
import { deployment, UNIT } from '../../chain/config';
import { explain, type Problem } from '../../chain/errors';
import { readMine } from '../../chain/fhe';
import { balanceHandle, isEmpty, mintUsdc, wrapUsdc } from '../../chain/netroom';
import type { Wallet } from '../../chain/wallet';
import { money } from '../../lib/money';
import { Amount, Busy, ProblemNote, Sealed } from '../../ui/bits';
import type { Steps } from './useSteps';

const TEST_MONEY = 10_000n * UNIT;

export type Balance = ReturnType<typeof useBalance>;

/**
 * The wallet's cUSDC balance. It is encrypted, so it is read on request, or by itself if `silent` says that
 * this needs no new signature. `tick` changes when the balance may have changed.
 */
export function useBalance(wallet: Wallet, silent: boolean, tick: unknown) {
  const [handle, setHandle] = useState<Hex>();
  const [known, setKnown] = useState<Record<Hex, bigint>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();

  const refresh = useCallback(() => balanceHandle(wallet.address).then(setHandle, () => undefined), [wallet.address]);
  useEffect(() => void refresh(), [refresh, tick]);

  const read = useCallback(async () => {
    if (!handle || isEmpty(handle)) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const values = await readMine(wallet, [handle], deployment!.token);
      setKnown((before) => ({ ...before, [handle]: values[handle] as bigint }));
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setBusy(false);
    }
  }, [wallet, handle]);

  // A wallet that never held cUSDC has no ciphertext at all.
  const value = handle === undefined ? undefined : isEmpty(handle) ? 0n : known[handle];
  useEffect(() => {
    if (silent && handle && value === undefined && !busy && !problem) void read();
  }, [silent, handle, value, busy, problem, read]);

  return { handle, value, busy, problem, read, refresh, neverHeld: handle !== undefined && isEmpty(handle) };
}

/** True if the balance is known to be too small. A second payment would show everyone that the first fell short. */
export const isShort = (balance: Balance, due?: bigint) => due !== undefined && balance.value !== undefined && balance.value < due;


export function CashBox({ wallet, balance, due, again, steps }: { wallet: Wallet; balance: Balance; due?: bigint; again?: boolean; steps: Steps }) {
  const { handle, value, problem, read } = balance;
  const { busy, step, run, gas } = steps;
  const short = isShort(balance, due);

  const getMoney = () =>
    run('money', async () => {
      await gas(wallet);
      await step(`Making ${money(TEST_MONEY)} test USDC`, () => mintUsdc(wallet, TEST_MONEY));
      await step('Turning it into cUSDC, so that your balance is encrypted', () => wrapUsdc(wallet, TEST_MONEY));
      await balance.refresh();
    });

  return (
    <div className="cash">
      <div className="cash-line">
        <span>Your cUSDC balance</span>
        {value !== undefined ? <Amount value={value} fresh={!short} tone={short ? 'out' : undefined} /> : <Sealed handle={handle} title="Encrypted for you. Not read yet." />}
      </div>
      <CashAdvice balance={balance} due={due} again={again} />
      <div className="actions">
        <button type="button" className={`button compact${short ? '' : ' plain'}`} disabled={Boolean(busy)} onClick={getMoney}>
          <Busy busy={busy === 'money'} label="Getting test money…">
            Get 10,000 test cUSDC
          </Busy>
        </button>
        {value === undefined && wallet.kind === 'browser' && handle && (
          <button type="button" className="button plain compact" disabled={balance.busy} onClick={() => void read()}>
            <Busy busy={balance.busy} label="Reading…">
              Read my balance
            </Busy>
          </button>
        )}
      </div>
      <ProblemNote problem={problem} onRetry={() => void read()} />
    </div>
  );
}

function CashAdvice({ balance, due, again }: { balance: Balance; due?: bigint; again?: boolean }) {
  if (isShort(balance, due)) {
    return (
      <p className="small" role="status">
        You have to pay in <Amount value={due!} />, so your balance is too small. Get more first.
        {!again && ' If you pay in now, nothing is taken, and paying in a second time shows everyone that you were short.'}
      </p>
    );
  }
  if (due === 0n) {
    return (
      <p className="small muted">
        You are owed at least as much as you owe, so your payment is an encrypted zero.
        {balance.neverHeld && ' But this wallet has never held cUSDC, and everyone can see that. They would know that you are not paying. Get some first to hide it.'}
      </p>
    );
  }
  if (balance.value === undefined) return <p className="small muted">Compare it with what you have to pay in. If it is too small, you would have to pay in twice, and everyone can see that.</p>;
  return <p className="small muted">cUSDC is Zama's encrypted test version of USDC. You can read your balance, and so can the token's issuer. Other members cannot.</p>;
}
