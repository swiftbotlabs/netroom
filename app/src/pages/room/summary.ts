import { isAddressEqual, type Address, type Hex } from 'viem';
import { netroomAbi } from '../../chain/abi';
import { deployment } from '../../chain/config';
import { practiceFirms, roomsOf } from '../../chain/netroom';
import { publicClient } from '../../chain/wallet';
import type { Facts } from './words';

export type Summary = Facts & { practice: boolean; settledOk: Hex; opener: Address };

const bits = (mask: number, size: number) => Array.from({ length: size }, (_, i) => (mask & (1 << i)) !== 0);

/** Just enough of a room for a list. The full `loadRoom` asks for every seat and every line as well. */
export async function loadSummary(id: bigint, firms: readonly Address[]): Promise<Summary> {
  const at = { address: deployment!.netroom, abi: netroomAbi } as const;
  const [raw, members] = await Promise.all([
    publicClient.readContract({ ...at, functionName: 'getRoom', args: [id] }),
    publicClient.readContract({ ...at, functionName: 'getMembers', args: [id] }),
  ]);
  const totals = raw.recorded ? await publicClient.readContract({ ...at, functionName: 'getTotals', args: [id] }) : undefined;
  return {
    id,
    stage: (['open', 'open', 'closed', 'unwound'] as const)[raw.stage],
    members: [...members],
    submitted: bits(raw.submitted, members.length),
    funded: bits(raw.funded, members.length),
    deadline: Number(raw.deadline),
    previous: raw.previous || undefined,
    next: raw.next || undefined,
    publishTotals: raw.publishTotals,
    totals: totals && { settled: totals.settled },
    settledOk: raw.settledOk as Hex,
    opener: raw.opener,
    practice: members.some((member) => firms.some((firm) => isAddressEqual(firm, member))),
  };
}

/**
 * The rooms that list this wallet, `max` of them. Anybody can list any address, so rooms this wallet opened or
 * entered debts in come first and can't be pushed off the page by rooms of strangers.
 */
export async function myRooms(member: Address, max: number): Promise<{ rooms: Summary[]; more: boolean }> {
  const [ids, firms] = await Promise.all([roomsOf(member, BigInt(max * 4)), practiceFirms().catch(() => [])]);
  const all = await Promise.all(ids.map((id) => loadSummary(id, firms)));
  const joined = (room: Summary) => isAddressEqual(room.opener, member) || room.submitted.some((done, i) => done && isAddressEqual(room.members[i], member));
  const rooms = [...all.filter(joined), ...all.filter((room) => !joined(room))];
  return { rooms: rooms.slice(0, max), more: rooms.length > max };
}
