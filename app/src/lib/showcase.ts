import { UNIT } from '../chain/config';

/**
 * The room that the start page plays with: room 1 on BSC testnet, the recorded run in EVIDENCE.md. Its two totals
 * are public. Its debts are not. Part of what each practice firm owes was drawn at random under encryption, so we
 * don't know those amounts either.
 * A test compares these numbers with the record of that run.
 */
export const SHOWCASE = { id: 1n, gross: 38_547n * UNIT, net: 4_528n * UNIT };
export const SHOWCASE_NAMES = ['Visitor', 'Alder Mills', 'Birch Freight', 'Cedar Packaging', 'Dune Retail'];
