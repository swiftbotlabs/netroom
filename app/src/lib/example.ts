import type { NetFlow } from '../ui/Table';
import { UNIT } from '../chain/config';
import { EXAMPLE } from './exampleDebts';

/** A made-up room for the start page. Everything shown about it is computed from this one table. */
export const FIRMS = ['Elm Studio', 'Alder Mills', 'Birch Freight', 'Cedar Packaging', 'Dune Retail'];

export const owes = (from: number, to: number) => BigInt(EXAMPLE[from][to]) * UNIT;
const seats = FIRMS.map((_, i) => i);
const total = (list: bigint[]) => list.reduce((a, b) => a + b, 0n);

/** Positive: the firm gets money. Negative: it pays. */
export const nets: NetFlow[] = seats.map((i) => ({ amount: total(seats.map((j) => owes(j, i))) - total(seats.map((j) => owes(i, j))) }));
export const gross = total(seats.flatMap((i) => seats.map((j) => owes(i, j))));
export const paid = total(nets.map((n) => (n.amount! < 0n ? -n.amount! : 0n)));
export const invoices = EXAMPLE.flat().filter(Boolean).length;
export const payers = nets.filter((n) => n.amount! < 0n).length;
