// Small things kept in this browser only. Nothing here is a secret amount: handles and notes.
import type { Hex } from 'viem';
import { deployment } from '../../chain/config';

function load<T>(key: string, id: string): T | undefined {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, T>)[id];
  } catch {
    return undefined;
  }
}

function save<T>(key: string, id: string, value: T) {
  try {
    const all = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, T>;
    localStorage.setItem(key, JSON.stringify({ ...all, [id]: value }));
  } catch {
    /* it lasts as long as the page */
  }
}

const LOOKED = 'netroom.looked';
const NOTES = 'netroom.notes';
const roomKey = (room: bigint) => `${deployment?.netroom}:${room}`;

/** The encrypted lines this wallet has already looked at, by seat. */
export const lookedAt = (room: bigint, address: string) => load<Hex[]>(LOOKED, `${roomKey(room)}:${address}`) ?? [];
export const saveLookedAt = (room: bigint, address: string, handles: Hex[]) => save(LOOKED, `${roomKey(room)}:${address}`, handles);

/** The note text of a room this browser opened. The chain only has its fingerprint. */
export const noteOf = (room: bigint) => load<string>(NOTES, roomKey(room));
export const saveNote = (room: bigint, text: string) => save(NOTES, roomKey(room), text);
