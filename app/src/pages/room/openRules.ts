import { isAddress, isAddressEqual, zeroAddress, type Address } from 'viem';
import { deployment } from '../../chain/config';

export interface Row {
  address: string;
  name: string;
}

export const MIN_MEMBERS = 3;
export const MAX_MEMBERS = 10;
export const MIN_TO_PUBLISH = 4;

export const isBlank = (row: Row) => !row.address.trim() && !row.name.trim();

/** What is wrong with a row, in words, or undefined if nothing is. Blank rows are ignored. */
export function rowProblem(rows: Row[], index: number, me: Address): string | undefined {
  const text = rows[index].address.trim();
  if (isBlank(rows[index])) return undefined;
  if (!text) return 'Add the address that belongs to this name.';
  if (!/^0x/i.test(text)) return 'An address starts with 0x.';
  if (!/^0x[0-9a-f]*$/i.test(text)) return 'An address has only the digits 0 to 9 and the letters a to f after 0x.';
  if (text.length !== 42) return `An address has 42 characters. This one has ${text.length}.`;
  if (!isAddress(text)) return 'One character looks wrong. Copy the address again.';
  if (isAddressEqual(text, me)) return 'That is you. You are always in the room.';
  const own = [zeroAddress, deployment!.netroom, deployment!.token];
  if (own.some((address) => isAddressEqual(address, text))) return 'That is a contract, not a member.';
  const first = rows.findIndex((row) => row.address.trim().toLowerCase() === text.toLowerCase());
  if (first < index) return `This is the same address as member ${first + 2}.`;
  return undefined;
}

/** The addresses that will be in the room besides the person opening it. */
export const goodRows = (rows: Row[], me: Address) =>
  rows.filter((row, i) => !isBlank(row) && !rowProblem(rows, i, me)).map((row) => ({ address: row.address.trim() as Address, name: row.name.trim() }));
