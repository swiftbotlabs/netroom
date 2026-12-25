import { parseEther } from 'viem';
import { LOCAL } from './config';
import { publicClient, type Wallet } from './wallet';
import { gasBalance } from './netroom';

/** Enough for one more practice room at the usual BSC testnet gas price. The same number as ENOUGH_BNB in worker/. */
export const ENOUGH_GAS = parseEther('0.002');
/** One practice room costs about 0.0012, and every step needs a little more than it spends. */
const ONE_ROOM = parseEther('0.0015');

/** Gets a guest wallet the test BNB it needs. On BSC testnet our small Worker sends it. */
export async function ensureGas(wallet: Wallet): Promise<void> {
  if ((await gasBalance(wallet.address)) >= ENOUGH_GAS) return;
  if (LOCAL) {
    await publicClient.request({
      method: 'hardhat_setBalance',
      params: [wallet.address, '0x8ac7230489e80000'],
    } as never);
    return;
  }
  const response = await fetch('/api/gas', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ address: wallet.address }),
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    // Without our help this wallet can still go on if what it holds covers a room.
    if ((await gasBalance(wallet.address)) >= ONE_ROOM) return;
    throw new Error(body.error ?? 'Test gas is not available right now.');
  }
  for (let i = 0; i < 40; ++i) {
    if ((await gasBalance(wallet.address)) >= ENOUGH_GAS) return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error('The test gas has not arrived yet. Please try again in a minute.');
}
