// A table where firms gather before a room is opened, reached by a link.
//
// Whoever is in a room can read the debts that are entered towards it, so it matters that nobody slips in an address
// on the way. Each firm's address and name are therefore encrypted here, with a key that is only in the link, in the
// part after the #. Browsers don't send that part to the site: our server keeps the cards but can't read or forge one.
import { getAddress, isAddress, type Address } from 'viem';

export interface Invite {
  id: string;
  key: string;
}
export interface Card {
  address: Address;
  name: string;
  /** The firm that made the link and will open the room. */
  host?: boolean;
}

export const NAME_LENGTH = 24;
/** Every card is padded to this length, so that it does not show how long the name is. */
const CARD_BYTES = 192;
const KEY = /^[\w-]{22}$/;

const toText = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const toBytes = (text: string) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));

const cipher = (id: string, iv: Uint8Array<ArrayBuffer>) => ({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`netroom invite ${id}`) });
const secret = (key: string, use: 'encrypt' | 'decrypt') => crypto.subtle.importKey('raw', toBytes(key), 'AES-GCM', false, [use]);

export async function seal({ id, key }: Invite, card: Card): Promise<string> {
  const text = new TextEncoder().encode(JSON.stringify([card.address, card.name.trim().slice(0, NAME_LENGTH), card.host ? 1 : 0]));
  const padded = new Uint8Array(CARD_BYTES).fill(32);
  padded.set(text);
  const iv = random(12);
  const sealed = new Uint8Array(await crypto.subtle.encrypt(cipher(id, iv), await secret(key, 'encrypt'), padded));
  return toText(new Uint8Array([...iv, ...sealed]));
}

/** The card, or undefined if it was not made with this link. */
export async function unseal({ id, key }: Invite, sealed: string): Promise<Card | undefined> {
  try {
    const bytes = toBytes(sealed);
    const plain = await crypto.subtle.decrypt(cipher(id, bytes.slice(0, 12)), await secret(key, 'decrypt'), bytes.slice(12));
    const [address, name, host] = JSON.parse(new TextDecoder().decode(plain)) as unknown[];
    if (typeof address !== 'string' || !isAddress(address) || typeof name !== 'string') return undefined;
    return { address: getAddress(address), name: name.slice(0, NAME_LENGTH), host: host === 1 };
  } catch {
    return undefined;
  }
}

/** Cards with a repeated address are left out: a firm that sits down twice still has one seat. */
export async function readCards(invite: Invite, sealed: string[]): Promise<Card[]> {
  const cards = (await Promise.all(sealed.map((card) => unseal(invite, card)))).filter((card) => card !== undefined);
  return cards.filter((card, i) => cards.findIndex((other) => other.address === card.address) === i);
}

export const inviteUrl = ({ id, key }: Invite) => `${window.location.origin}/join/${id}#${key}`;
export function inviteFrom(id: string, hash: string): Invite | undefined {
  const key = hash.replace(/^#/, '');
  return KEY.test(key) ? { id, key } : undefined;
}

/** A sentence from our server that can be shown as it is. */
export class TableError extends Error {
  readonly gone: boolean;
  constructor(message: string, status?: number) {
    super(message);
    this.gone = status === 404;
  }
}

async function call<T>(path: string, body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/table${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new TableError('The site did not answer. Check your connection and try again.');
  }
  const answer = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new TableError(answer.error ?? 'The site did not answer. Try again in a minute.', response.status);
  return answer;
}

export async function newInvite(): Promise<Invite> {
  const { id } = await call<{ id: string }>('', {});
  return { id, key: toText(random(16)) };
}

export const look = async (invite: Invite) => readCards(invite, (await call<{ cards: string[] }>(`/${invite.id}`)).cards);

const newSeat = () => [...random(16)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** Takes a seat. A practice firm gets one of its own (`another`) next to the seat of this browser. */
export async function sit(invite: Invite, card: Card, another = false): Promise<Card[]> {
  const { seat } = another ? { seat: newSeat() } : (seatAt(invite.id) ?? remember(invite.id, { seat: newSeat() }));
  return readCards(invite, (await call<{ cards: string[] }>(`/${invite.id}`, { seat, card: await seal(invite, card) })).cards);
}

// What this browser remembers of a table: the secret of its seat, and for whoever made the link, the link.

interface Seat {
  seat: string;
  /** The newest room this wallet was in when it sat down. The one we wait for comes after it. */
  after?: string;
}
const seatKey = (id: string) => `netroom.seat.${id}`;
const HOSTING = 'netroom.hosting';
const own = new Map<string, Seat>();

export function seatAt(id: string): Seat | undefined {
  try {
    const saved = localStorage.getItem(seatKey(id));
    if (saved) return JSON.parse(saved) as Seat;
  } catch {
    // private browsing: only this page remembers
  }
  return own.get(id);
}
export function remember(id: string, seat: Seat): Seat {
  own.set(id, seat);
  try {
    localStorage.setItem(seatKey(id), JSON.stringify(seat));
  } catch {
    /* only this page remembers */
  }
  return seat;
}

export function hosting(): Invite | undefined {
  try {
    const [id, key] = (sessionStorage.getItem(HOSTING) ?? '').split('#');
    return id && key ? inviteFrom(id, key) : undefined;
  } catch {
    return undefined;
  }
}
export function setHosting(invite?: Invite) {
  try {
    if (invite) sessionStorage.setItem(HOSTING, `${invite.id}#${invite.key}`);
    else sessionStorage.removeItem(HOSTING);
  } catch {
    /* the link lasts as long as the page */
  }
}
