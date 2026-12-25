import { useCallback, useState } from 'react';
import { explain, type Problem } from '../../chain/errors';
import { ENOUGH_GAS, ensureGas } from '../../chain/gas';
import { gasBalance } from '../../chain/netroom';
import type { Wallet } from '../../chain/wallet';

export interface LogLine {
  text: string;
  hash?: string;
  state: 'now' | 'done';
}

export type Steps = ReturnType<typeof useSteps>;

/** Runs one job at a time and keeps a list of what it did. */
export function useSteps() {
  const [log, setLog] = useState<LogLine[]>([]);
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<Problem>();

  const step = useCallback(async <T,>(text: string, work: () => Promise<T>): Promise<T> => {
    setLog((lines) => [...lines, { text, state: 'now' }]);
    const result = await work();
    const { transactionHash, hash } = (result ?? {}) as { transactionHash?: string; hash?: string };
    setLog((lines) => lines.map((line, i) => (i === lines.length - 1 ? { ...line, state: 'done', hash: transactionHash ?? hash } : line)));
    return result;
  }, []);

  const run = useCallback(async (name: string, work: () => Promise<void>) => {
    setBusy(name);
    setProblem(undefined);
    setLog([]);
    try {
      await work();
    } catch (error) {
      setProblem(explain(error));
      setLog((lines) => lines.filter((line) => line.state === 'done'));
    } finally {
      setBusy(undefined);
    }
  }, []);

  /** Guest wallets start with nothing, so they get test gas the first time they need it. */
  const gas = useCallback(
    async (wallet: Wallet) => {
      if (wallet.kind !== 'guest' || (await gasBalance(wallet.address)) >= ENOUGH_GAS) return;
      await step('Getting test BNB for the network fees', () => ensureGas(wallet));
    },
    [step],
  );

  return { log, busy, problem, step, run, gas };
}
