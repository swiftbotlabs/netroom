import { useEffect, useMemo, useState } from 'react';
import { zeroHash, type Hex } from 'viem';
import { isEmpty, shortSeats, type Room } from '../../chain/netroom';
import type { Wallet } from '../../chain/wallet';
import { asAmount, asFlag, readableBy, useReader } from '../../lib/useRoom';
import { lookedAt, saveLookedAt } from './store';

type Maybe = bigint | undefined;

const total = (list: Maybe[]): Maybe => (list.every((v) => v !== undefined) ? (list as bigint[]).reduce((a, b) => a + b, 0n) : undefined);

export type MyBook = ReturnType<typeof useMyBook>;

/** Everything one member may read about a room, and what is new since that member last looked. */
export function useMyBook(room: Room, seat: number, wallet: Wallet) {
  const reader = useReader(wallet);
  const { clear, read, busy, problem } = reader;
  const { looked, current, accept } = useLooked(room, seat, wallet, clear);

  const entered = room.submitted[seat];
  // A line that somebody replaced can still be read, which is how we show "it was 900, now it is 1,200".
  const changed = entered ? current.flatMap((handle, i) => (looked[i] && !isEmpty(looked[i]) && looked[i] !== handle ? [i] : [])) : [];
  const wanted = entered ? [...readableBy(room, seat), ...changed.map((i) => looked[i])] : [];
  const unread = wanted.filter((handle) => clear[handle] === undefined);

  // A guest wallet signs by itself. A browser wallet asks once; after that, new values need no signature.
  const silent = wallet.kind === 'guest' || Object.keys(clear).length > 0;
  const unreadKey = unread.join();
  useEffect(() => {
    if (silent && unreadKey && !busy && !problem) void read(unreadKey.split(',') as Hex[]);
  }, [silent, unreadKey, busy, problem, read]);

  const debts = room.members.map((_, i) => (i === seat ? 0n : entered ? asAmount(clear, room.lines[seat][i]) : undefined));
  // A member that has not entered anything yet has an empty line, which is not the same as zero.
  const claims = room.members.map((_, i) => (i === seat ? 0n : asAmount(clear, room.lines[i][seat])));
  const owes = total(debts);
  const owed = total(claims);
  const net = owes !== undefined && owed !== undefined ? owed - owes : undefined;

  const mine = room.seats[seat];
  const toPay = asAmount(clear, mine.toPay);
  const paidIn = asAmount(clear, mine.paidIn);
  const ok = room.funded[seat] ? asFlag(clear, mine.ok) : undefined;
  const allPaid = asFlag(clear, room.settledOk);

  return {
    reader,
    unread,
    debts,
    claims,
    owes,
    owed,
    /** Positive: you are paid. Negative: you pay. */
    net,
    paidOut: asAmount(clear, mine.paidOut),
    /** What still has to come out of your balance. */
    due: toPay !== undefined && paidIn !== undefined ? toPay - paidIn : net === undefined ? undefined : net < 0n ? -net : 0n,
    /** False once we know that your payment did not cover your net debt. Only you can read this. */
    ok,
    /** Known once everybody has paid in: false means that somebody was short, but not who. */
    allPaid,
    /** Who was short. Members that paid in full learn this when the room closes; nobody does before. */
    shortSeats: shortSeats(asAmount(clear, mine.whoPaid), room.members.length) ?? (ok === false ? [seat] : []),
    settled: room.stage === 'closed' ? (room.totals?.settled ?? allPaid) : undefined,
    /** True if reading needs no new signature from this member. */
    silent,
    changed: changed.map((i) => ({ seat: i, before: asAmount(clear, looked[i]), after: claims[i] })),
    accept,
  };
}

/** Remembers which version of every line about you has been on your screen, also after a reload. */
function useLooked(room: Room, seat: number, wallet: Wallet, clear: Record<Hex, unknown>) {
  const [looked, setLooked] = useState<Hex[]>(() => lookedAt(room.id, wallet.address));
  const key = room.members.map((_, i) => (i === seat ? zeroHash : room.lines[i][seat])).join();
  const current = useMemo(() => key.split(',') as Hex[], [key]);

  const keep = (handles: Hex[]) => {
    setLooked(handles);
    saveLookedAt(room.id, wallet.address, handles);
  };

  useEffect(() => {
    // The first time a line opens on screen it counts as seen. A replaced line has to be accepted.
    const next = current.map((handle, i) => (looked[i] && !isEmpty(looked[i]) ? looked[i] : clear[handle] !== undefined ? handle : zeroHash));
    if (next.some((handle, i) => handle !== (looked[i] ?? zeroHash))) keep(next);
  }, [current, clear, looked]);

  return { looked, current, accept: () => keep(current) };
}
