import { useEffect, useMemo, useRef, useState } from 'react';
import { isAddressEqual } from 'viem';
import { UNIT } from '../../chain/config';
import { encryptAmounts } from '../../chain/fhe';
import { ensureGas } from '../../chain/gas';
import { balanceHandle, fund, isEmpty, letNetroomCollect, mayCollect, mintUsdc, submitRow, wrapUsdc, type Room } from '../../chain/netroom';
import { standIns, type Wallet } from '../../chain/wallet';

/** A practice firm owes each other firm less than this, so that its test money always covers all of it. */
const MOST = 1_000;
const MONEY = 10_000n * UNIT;
const AGAIN = 5_000;

const madeUp = () => BigInt(crypto.getRandomValues(new Uint32Array(1))[0] % MOST) * UNIT;

/**
 * Plays the practice firms that this browser added to the room: they enter made-up debts at once, and agree and pay in
 * after the person who added them has. They are ordinary members to the contract. Returns what is going on, in words.
 */
export function useStandIns(room: Room, seat: number, wallet: Wallet, busy: boolean, refresh: () => Promise<unknown>) {
  const [doing, setDoing] = useState<string>();
  const members = room.members.join();
  const mine = useMemo(() => standIns().filter(({ address }) => members.split(',').some((member) => isAddressEqual(member as typeof address, address))), [members]);
  const now = useRef({ room, busy });
  now.current = { room, busy };

  useEffect(() => {
    if (!mine.length || room.stage !== 'open') return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const seatOf = (who: Wallet) => now.current.room.members.findIndex((member) => isAddressEqual(member, who.address));

    const next = async () => {
      const { room } = now.current;
      const entering = mine.find((who) => !room.submitted[seatOf(who)]);
      if (entering) {
        setDoing('The practice firm is entering its debts…');
        await ensureGas(entering);
        const { handles, proof } = await encryptAmounts(wallet, room.members.slice(1).map(madeUp), entering.address);
        await submitRow(entering, room.id, handles, proof);
        await refresh();
        return;
      }
      const paying = room.funded[seat] && room.submitted.every(Boolean) ? mine.find((who) => !room.funded[seatOf(who)]) : undefined;
      if (paying) {
        setDoing('The practice firm is paying in…');
        await ensureGas(paying);
        if (isEmpty(await balanceHandle(paying.address))) {
          await mintUsdc(paying, MONEY);
          await wrapUsdc(paying, MONEY);
        }
        if (!(await mayCollect(paying.address))) await letNetroomCollect(paying);
        await fund(paying, room.id, now.current.room.version);
        await refresh();
      }
    };
    const loop = async () => {
      // One encryption at a time: the person's own comes first.
      if (!now.current.busy) await next().catch((error) => console.warn('A practice firm has to try again:', error));
      setDoing(undefined);
      if (!stopped) timer = setTimeout(() => void loop(), now.current.busy ? 1_000 : AGAIN);
    };
    timer = setTimeout(() => void loop(), 500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine, room.id, room.stage, seat, wallet, refresh]);

  return doing;
}
