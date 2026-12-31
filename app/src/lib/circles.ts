// How far does cancelling circles of debt get, compared with netting everybody at once? Used by the start page and by
// scripts/circles.mjs. Plain numbers, nothing encrypted.
export type Debts = readonly (readonly number[])[];

const copy = (debts: Debts) => debts.map((row) => [...row]);
export const gross = (debts: Debts) => debts.flat().reduce((sum, debt) => sum + debt, 0);
export const count = (debts: Debts) => debts.flat().filter(Boolean).length;
const firms = (debts: Debts) => debts.map((_, i) => i);
/** What a firm owes, less what it is owed. */
export const position = (debts: Debts, firm: number) => firms(debts).reduce((sum, other) => sum + debts[firm][other] - debts[other][firm], 0);

/** Every circle of two or more firms, each written once, starting at its lowest number. */
function circlesFrom(all: number[], path: number[]): number[][] {
  const found = path.length > 1 ? [path] : [];
  for (const next of all) if (next > path[0] && !path.includes(next)) found.push(...circlesFrom(all, [...path, next]));
  return found;
}
const circles = (debts: Debts) => firms(debts).flatMap((first) => circlesFrom(firms(debts), [first]));
const edges = (circle: number[]) => circle.map((firm, i) => [firm, circle[(i + 1) % circle.length]] as const);

/** What is left after taking the smallest debt of one circle off all its debts, for the circle where that helps most. */
export function afterBestCircle(debts: Debts): number[][] {
  const options = circles(debts).map((circle) => {
    const left = copy(debts);
    const least = Math.min(...edges(circle).map(([from, to]) => left[from][to]));
    for (const [from, to] of edges(circle)) left[from][to] -= least;
    return left;
  });
  return options.reduce((a, b) => (gross(b) < gross(a) ? b : a));
}

/**
 * What is left after as many circles as you like, chosen as well as possible: take circles away, and put debts back where
 * that makes room for more, until no change is left that cancels anything (the standard method for a largest circulation).
 */
export function afterEveryCircle(debts: Debts): number[][] {
  const left = copy(debts);
  const step = (from: number, to: number) => (left[from][to] > 0 ? 1 : debts[to][from] - left[to][from] > 0 ? -1 : -Infinity);
  const gain = (circle: number[]) => edges(circle).reduce((sum, [from, to]) => sum + step(from, to), 0);
  for (;;) {
    const circle = circles(debts).find((candidate) => gain(candidate) > 0);
    if (!circle) return left;
    const room = Math.min(...edges(circle).map(([from, to]) => (step(from, to) === 1 ? left[from][to] : debts[to][from] - left[to][from])));
    for (const [from, to] of edges(circle)) {
      if (step(from, to) === 1) left[from][to] -= room;
      else left[to][from] += room;
    }
  }
}
