import { formatUnits, parseUnits } from 'viem';

/** 4200000000n -> "4,200" ; 4200500000n -> "4,200.50" */
export function money(value: bigint): string {
  const text = formatUnits(value < 0n ? -value : value, 6);
  const [whole, cents = ''] = text.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = cents ? `.${cents.padEnd(2, '0')}` : '';
  return `${value < 0n ? '−' : ''}${grouped}${fraction}`;
}

/** Reads "4,200.50" as units. Returns undefined for anything that is not a plain amount. */
export function parseMoney(text: string): bigint | undefined {
  const plain = text.replace(/[,\s$]/g, '');
  if (plain === '') return 0n;
  if (!/^\d{1,11}(\.\d{0,6})?$/.test(plain)) return undefined;
  return parseUnits(plain, 6);
}

export const percent = (part: bigint, whole: bigint) => (whole === 0n ? 0 : Number((part * 1000n) / whole) / 10);

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
export const shortHandle = (handle: string) => `${handle.slice(0, 10)}…${handle.slice(-6)}`;
