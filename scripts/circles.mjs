// What is the difference between cancelling circles of debt and netting everybody at once?
// Works it out for the eleven invoices on the start page. Needs nothing installed: node scripts/circles.mjs
import { afterBestCircle, afterEveryCircle, count, gross, position } from '../app/src/lib/circles.ts';
import { EXAMPLE } from '../app/src/lib/exampleDebts.ts';

const dollars = (amount) => amount.toLocaleString('en-US');
const one = afterBestCircle(EXAMPLE);
const every = afterEveryCircle(EXAMPLE);
const positions = EXAMPLE.map((_, firm) => position(EXAMPLE, firm));
for (const left of [one, every]) {
  if (positions.some((before, firm) => before !== position(left, firm))) throw new Error('A firm ended up with a different balance.');
}
const payers = positions.filter((amount) => amount > 0);

console.log(`Owed: ${dollars(gross(EXAMPLE))} dollars in ${count(EXAMPLE)} invoices.`);
console.log(`Best single circle: ${dollars(gross(one))} still to pay, in ${count(one)} invoices.`);
console.log(`As many circles as you like, chosen as well as possible: ${dollars(gross(every))} still to pay.`);
console.log(`Everybody at once: ${dollars(payers.reduce((a, b) => a + b, 0))} to pay, by ${payers.length} firms, and no invoice left.`);
