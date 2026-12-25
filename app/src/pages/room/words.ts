// How a room's state is put into words. Used by the list of rooms and by the room itself.
import type { Room } from '../../chain/netroom';

/** The public facts these sentences need. */
export type Facts = Pick<Room, 'id' | 'stage' | 'members' | 'submitted' | 'funded' | 'deadline' | 'previous' | 'next' | 'publishTotals'> & {
  totals?: { settled: boolean };
};

export type Phase = 'debts' | 'payments' | 'ready' | 'late' | 'closed' | 'unwound';

export function phaseOf(room: Facts, now: number): Phase {
  if (room.stage !== 'open') return room.stage;
  if (room.funded.every(Boolean)) return 'ready';
  if (now >= room.deadline) return 'late';
  return room.submitted.every(Boolean) ? 'payments' : 'debts';
}

/** `settled` is undefined when the person looking cannot know, or has not read it yet. */
export function stateWords(room: Facts, phase: Phase, settled?: boolean): { text: string; tone: 'wait' | 'good' | 'bad' | '' } {
  if (phase === 'debts') return { text: 'Waiting for debts', tone: 'wait' };
  if (phase === 'payments') return { text: 'Waiting for payments', tone: 'wait' };
  if (phase === 'ready') return { text: 'Everyone has paid in', tone: 'wait' };
  if (phase === 'late') return { text: 'Time is up', tone: 'bad' };
  if (phase === 'unwound') return { text: room.funded.some(Boolean) ? 'Called off and refunded' : 'Called off', tone: 'bad' };
  if (settled === undefined) return { text: 'Closed', tone: '' };
  return settled ? { text: 'Settled', tone: 'good' } : { text: 'Refunded', tone: 'bad' };
}

export const count = (list: boolean[], value = true) => list.filter((item) => item === value).length;

export const people = (n: number) => (n === 1 ? '1 member' : `${n} members`);

/** What this member has to do next. `act` is true when the room is waiting for this member. */
export function nextFor(room: Facts, seat: number, phase: Phase, settled?: boolean): { text: string; act: boolean } {
  if (phase === 'debts') {
    if (!room.submitted[seat]) return { text: 'Enter what you owe the others.', act: true };
    return { text: `Nothing right now. ${people(count(room.submitted, false))} still to enter debts.`, act: false };
  }
  if (phase === 'payments') {
    if (!room.funded[seat]) return { text: 'Check the amounts, then pay in.', act: true };
    return { text: `Nothing right now. ${people(count(room.funded, false))} still to pay in.`, act: false };
  }
  if (phase === 'ready') return { text: 'Settle the room. Any member can do it.', act: true };
  if (phase === 'late') {
    return room.funded.some(Boolean)
      ? { text: "Get everyone's money back. Not everyone paid in on time.", act: true }
      : { text: 'Nothing. Time ran out before anyone paid in.', act: false };
  }
  if (room.next) return { text: `Carried on in room ${room.next}.`, act: false };
  if (phase === 'unwound') return { text: `${room.funded.some(Boolean) ? 'Everyone got their money back.' : 'No money had been paid in.'} You can start again from ${room.previous ? `room ${room.previous}` : 'this room'}.`, act: false };
  if (settled === undefined) return { text: 'Open it to read how it ended.', act: false };
  return settled
    ? { text: 'Nothing. Your statement is in the room.', act: false }
    : { text: 'The money is back. You can settle again without the member who was short.', act: false };
}

/** "Cedar", "Cedar and Dune", "Cedar, Dune and Elm" */
export function listNames(names: string[]): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Who has not done something yet. A long list of names says less than a number, and the names are in the list of members. */
export function missingNames(flags: boolean[], names: string[]): string {
  const missing = names.filter((_, i) => !flags[i]);
  return missing.length > 4 ? people(missing.length) : listNames(missing);
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

export function timeLeft(deadline: number, now: number): string {
  const seconds = deadline - now;
  if (seconds <= 0) return 'time is up';
  if (seconds < 60) return 'less than a minute left';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${plural(minutes, 'minute')} left`;
  const hours = Math.floor(minutes / 60);
  if (hours < 5) return minutes % 60 ? `${plural(hours, 'hour')} ${minutes % 60} min left` : `${plural(hours, 'hour')} left`;
  if (hours < 48) return `${hours} hours left`;
  return `${Math.floor(hours / 24)} days left`;
}

const dateTime = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const when = (seconds: number) => dateTime.format(new Date(seconds * 1000));

/** What an outsider learns from the table of debts. */
export const ZEROS_NOTE = 'An outsider can see that a line exists, but not what it says. A debt of zero looks like any other.';
