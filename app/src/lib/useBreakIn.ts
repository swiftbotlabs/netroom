import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isAddressEqual, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { deployment } from '../chain/config';
import { isEmpty, type Room } from '../chain/netroom';
import { askInPublic, askWithKey, type Answer } from '../chain/relayer';
import type { Wallet } from '../chain/wallet';
import { totalsAreSigned, type Totals } from '../pages/checkChain';

/**
 * The ways to ask Zama's network for a room's sealed amounts.
 * `anyone`: without a name. `stranger`: with the signature of a key made a moment ago. `member`: with the visitor's own
 * key, in a room it sits in. `published`: the same request as `anyone`, for the totals that the room did open.
 */
export type Way = 'anyone' | 'stranger' | 'member' | 'published';

export interface Attempt {
  way: Way;
  answer: Answer;
  /** Who asked, when it was asked in somebody's name. */
  as?: string;
  /** For `published`: the opened totals, and whether Zama's contract on BSC accepts their signatures. */
  totals?: Totals;
  signed?: boolean;
}

/** Every debt in the room that somebody entered. */
export const debtsOf = (room: Room): Hex[] => room.lines.flatMap((row, from) => row.filter((handle, to) => from !== to && !isEmpty(handle)));

export function useBreakIn(room: Room | undefined, wallet?: Wallet) {
  const [attempts, setAttempts] = useState<Partial<Record<Way, Attempt>>>({});
  const [last, setLast] = useState<Way>();
  const [busy, setBusy] = useState<Way>();
  const id = room?.id;
  const current = useRef(id);
  current.current = id;

  useEffect(() => {
    setAttempts({});
    setLast(undefined);
    setBusy(undefined);
  }, [id, wallet?.address]);

  const seat = useMemo(() => (room && wallet ? room.members.findIndex((m) => isAddressEqual(m, wallet.address)) : -1), [room, wallet]);

  const attack = useCallback(
    async (way: Way): Promise<Attempt | undefined> => {
      if (!room || !deployment) return undefined;
      setBusy(way);
      try {
        const attempt = await run(way, room, wallet);
        if (current.current !== room.id) return undefined;
        setAttempts((before) => ({ ...before, [way]: attempt }));
        setLast(way);
        return attempt;
      } finally {
        if (current.current === room.id) setBusy(undefined);
      }
    },
    [room, wallet],
  );

  return { attempts, last, busy, attack, seat };
}

async function run(way: Way, room: Room, wallet?: Wallet): Promise<Attempt> {
  if (way === 'anyone') return { way, answer: await askInPublic(debtsOf(room)) };
  if (way === 'published') return askPublished(room);
  if (way === 'stranger') {
    const stranger = privateKeyToAccount(generatePrivateKey());
    return { way, as: stranger.address, answer: await askWithKey(stranger, deployment!.netroom, debtsOf(room)) };
  }
  const account = wallet!.client.account!;
  try {
    const signTypedData = (request: object) => wallet!.client.signTypedData({ account, ...request } as never);
    return { way, as: wallet!.address, answer: await askWithKey({ address: wallet!.address, signTypedData }, deployment!.netroom, debtsOf(room)) };
  } catch (error) {
    // Only signing can throw here, and then nothing was asked.
    return { way, as: wallet!.address, answer: { verdicts: {}, values: {}, said: error instanceof Error ? error.message.split('\n')[0] : 'Not signed.', ms: 0 } };
  }
}

async function askPublished(room: Room): Promise<Attempt> {
  const handles = [room.settledOk, room.gross, room.net];
  const answer = await askInPublic(handles);
  const [settled, gross, net] = handles.map((handle) => answer.values[handle]);
  if (settled === undefined || gross === undefined || net === undefined) return { way: 'published', answer };
  const totals = { settled: settled !== 0n, gross, net };
  const signed = answer.proof ? await totalsAreSigned(room, totals, answer.proof).catch(() => undefined) : undefined;
  return { way: 'published', answer, totals, signed };
}
