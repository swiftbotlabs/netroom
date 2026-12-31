import { DurableObject } from 'cloudflare:workers';
import type { Env } from './settings';

const LIFETIME = 86_400_000;
/** As many seats as a room has. */
export const SEATS = 10;

export interface Cards {
  cards: string[];
}

/**
 * A table where firms gather before a room is opened: one per invite link.
 *
 * Each card is a firm's address and name, encrypted in its browser with a key that is only in the link, in the part
 * after the #. Browsers don't send that part. So this can neither read a card nor put in another address, which
 * matters: whoever is in the room can read the debts that are entered towards it. It keeps the cards for a day.
 */
export class InviteTable extends DurableObject<Env> {
  async open() {
    await this.ctx.storage.put('until', Date.now() + LIFETIME);
    await this.ctx.storage.setAlarm(Date.now() + LIFETIME);
  }

  /** `seat` is a secret of the browser that sits there. Sending another card for it replaces the first one. */
  async sit(seat: string, card: string): Promise<Cards | 'gone' | 'full'> {
    const seats = await this.#seats();
    if (!seats) return 'gone';
    const at = seats.findIndex((other) => other.seat === seat);
    if (at < 0 && seats.length >= SEATS) return 'full';
    if (at < 0) seats.push({ seat, card });
    else seats[at] = { seat, card };
    await this.ctx.storage.put('seats', seats);
    return { cards: seats.map((other) => other.card) };
  }

  async look(): Promise<Cards | 'gone'> {
    const seats = await this.#seats();
    return seats ? { cards: seats.map((other) => other.card) } : 'gone';
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }

  async #seats() {
    const until = await this.ctx.storage.get<number>('until');
    if (!until || until <= Date.now()) return undefined;
    return (await this.ctx.storage.get<{ seat: string; card: string }[]>('seats')) ?? [];
  }
}
