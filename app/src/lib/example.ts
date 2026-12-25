import type { Debt, NetFlow } from '../ui/Table';
import { UNIT } from '../chain/config';

/** A made-up room for the start page. Everything shown about it is computed from this one table. */
export const FIRMS = ['Elm Studio', 'Alder Mills', 'Birch Freight', 'Cedar Packaging', 'Dune Retail'];

/** OWES[a][b]: what firm a owes firm b, in whole dollars. */
const OWES = [
  [0, 4_200, 0, 900, 0],
  [0, 0, 6_480, 1_250, 0],
  [1_310, 0, 0, 6_900, 1_020],
  [0, 1_700, 0, 0, 6_350],
  [3_850, 3_900, 0, 0, 0],
];

export const owes = (from: number, to: number) => BigInt(OWES[from][to]) * UNIT;
const seats = FIRMS.map((_, i) => i);
const total = (list: bigint[]) => list.reduce((a, b) => a + b, 0n);

/** Positive: the firm gets money. Negative: it pays. */
export const nets: NetFlow[] = seats.map((i) => ({ amount: total(seats.map((j) => owes(j, i))) - total(seats.map((j) => owes(i, j))) }));
export const gross = total(seats.flatMap((i) => seats.map((j) => owes(i, j))));
export const paid = total(nets.map((n) => (n.amount! < 0n ? -n.amount! : 0n)));
export const invoices = OWES.flat().filter(Boolean).length;
export const payers = nets.filter((n) => n.amount! < 0n).length;

/** What a stranger sees: a sealed entry for every pair, because the zeros are sealed too. */
export const sealedDebts: Debt[] = seats.flatMap((from) => seats.filter((to) => to !== from).map((to) => ({ from, to })));
export const sealedNets: NetFlow[] = seats.map(() => ({}));
