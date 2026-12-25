import { formatUnits, type Address } from 'viem';
import { netroomAbi } from '../../chain/abi';
import { chain, deployment } from '../../chain/config';
import type { Room } from '../../chain/netroom';
import { publicClient } from '../../chain/wallet';

export interface StatementLine {
  name: string;
  address: Address;
  youOwe: bigint;
  owesYou: bigint;
}

/** Plain numbers with at least two decimals, so that a spreadsheet can add them up. */
function plain(value: bigint): string {
  const [whole, cents = ''] = formatUnits(value, 6).split('.');
  return `${whole}.${cents.padEnd(2, '0')}`;
}

/** Quotes text, and keeps a spreadsheet from running a name that starts like a formula. */
function cell(text: string): string {
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

const HEAD = ['Counterparty', 'Address', 'You owe', 'Owes you', 'Net', 'Token', 'Room', 'Contract', 'Chain id', 'Block', 'Transaction'];

export function statementCsv(room: Room, lines: StatementLine[], tx?: string): string {
  const proof = ['cUSDC', String(room.id), deployment!.netroom, String(chain.id), String(room.closedBlock), tx ?? ''];
  const row = (name: string, address: string, owe: bigint, owed: bigint) => [cell(name), address, plain(owe), plain(owed), plain(owed - owe), ...proof].join(',');
  const sum = (pick: (line: StatementLine) => bigint) => lines.reduce((total, line) => total + pick(line), 0n);
  return [
    HEAD.join(','),
    ...lines.map((line) => row(line.name, line.address, line.youOwe, line.owesYou)),
    row('Total', '', sum((line) => line.youOwe), sum((line) => line.owesYou)),
    '',
  ].join('\r\n');
}

/** The transaction that closed the room. Public nodes forget events, and then the block number has to do. */
export async function closingTransaction(room: Room): Promise<string | undefined> {
  const block = BigInt(room.closedBlock);
  const events = await publicClient
    .getContractEvents({ address: deployment!.netroom, abi: netroomAbi, eventName: 'RoomClosed', args: { roomId: room.id }, fromBlock: block, toBlock: block })
    .catch(() => []);
  return events[0]?.transactionHash;
}

export function download(text: string, fileName: string) {
  // The mark at the start tells Excel that the file is UTF-8.
  const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
