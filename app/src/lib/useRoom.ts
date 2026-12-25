import { useCallback, useEffect, useRef, useState } from 'react';
import type { Hex } from 'viem';
import { explain, type Problem } from '../chain/errors';
import { readMine, type ClearMap } from '../chain/fhe';
import { isEmpty, loadRoom, type Room } from '../chain/netroom';
import type { Wallet } from '../chain/wallet';

/** Keeps a room up to date while somebody is looking at it. */
export function useRoom(id: bigint | undefined, every = 4_000) {
  const [room, setRoom] = useState<Room>();
  const [missing, setMissing] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    if (id === undefined) return undefined;
    const ticket = ++latest.current;
    try {
      const next = await loadRoom(id);
      if (ticket !== latest.current) return next;
      setMissing(!next);
      setRoom(next);
      setProblem(undefined);
      return next;
    } catch (error) {
      if (ticket === latest.current) setProblem(explain(error));
      return undefined;
    }
  }, [id]);

  useEffect(() => {
    setRoom(undefined);
    setMissing(false);
    if (id === undefined) return;
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, every);
    return () => clearInterval(timer);
  }, [id, refresh, every]);

  return { room, missing, problem, refresh };
}

/** Everything in the room that this seat may read, in one list. */
export function readableBy(room: Room, seat: number): Hex[] {
  const own = room.seats[seat];
  return [
    ...room.members.flatMap((_, i) => (i === seat ? [] : [room.lines[seat][i], room.lines[i][seat]])),
    own.toPay,
    own.toReceive,
    own.paidIn,
    own.paidOut,
    own.ok,
    own.whoPaid,
    room.settledOk,
  ].filter((handle) => !isEmpty(handle));
}

/** Remembers what this wallet has read. Ciphertexts never change, so a value read once stays valid. */
export function useReader(wallet: Wallet | undefined) {
  const [clear, setClear] = useState<ClearMap>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const address = wallet?.address;

  useEffect(() => {
    setClear({});
    setProblem(undefined);
  }, [address]);

  const read = useCallback(
    async (handles: Hex[]): Promise<ClearMap | undefined> => {
      if (!wallet) return undefined;
      setBusy(true);
      setProblem(undefined);
      try {
        const values = await readMine(wallet, handles);
        setClear((before) => ({ ...before, ...values }));
        return values;
      } catch (error) {
        setProblem(explain(error));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [wallet],
  );

  return { clear, read, busy, problem };
}

export const asAmount = (clear: ClearMap, handle: Hex | undefined): bigint | undefined => {
  const value = handle ? clear[handle] : undefined;
  return typeof value === 'bigint' || typeof value === 'number' ? BigInt(value) : undefined;
};

export const asFlag = (clear: ClearMap, handle: Hex | undefined): boolean | undefined => {
  const value = handle ? clear[handle] : undefined;
  return value === undefined ? undefined : Boolean(value);
};
