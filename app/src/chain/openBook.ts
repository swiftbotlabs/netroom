import { numberToHex, type Address, type Hex } from 'viem';
import { deployment } from './config';
import { publicClient } from './wallet';

/** The debts of the start page's example in an ordinary contract. See contracts/src/practice/OpenBook.sol. */
export const openBook: { address: Address; hash: Hex } | undefined = deployment?.openBook;

const FIRMS = 5;

/**
 * Reads every debt out of the contract's storage. The contract keeps them in a `private` variable and has no
 * function that returns them; any node answers this question anyway.
 */
export async function readOpenBook(address: Address): Promise<bigint[][]> {
  const slots = await Promise.all(Array.from({ length: FIRMS * FIRMS }, (_, slot) => publicClient.getStorageAt({ address, slot: numberToHex(slot) })));
  if (slots.some((slot) => slot === undefined)) throw new Error('The node did not return every slot.');
  return Array.from({ length: FIRMS }, (_, from) => slots.slice(from * FIRMS, (from + 1) * FIRMS).map((slot) => BigInt(slot!)));
}
