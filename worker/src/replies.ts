// Every sentence a visitor can get from /api/gas and /api/table. The app shows them as they are.
import { siteHeaders } from './headers';

const OWN_WALLET = 'You can still use a wallet that holds test BNB.';

export const SAY = {
  badJson: 'Send a wallet address like this: {"address": "0x..."}.',
  badAddress: 'That is not a wallet address.',
  hasEnough: 'This wallet already has enough test BNB for the network fees.',
  otherSite: 'Test BNB can only be requested from the Netroom site itself.',
  onlyPost: 'This address only answers POST requests.',
  onlyGet: 'This address only answers GET requests.',
  onlyGetPost: 'This address only answers GET and POST requests.',
  tooLarge: 'That request is too large.',
  nothingHere: 'There is nothing here.',
  addressLimit: `This wallet has had all the test BNB we give to one wallet. ${OWN_WALLET}`,
  ipLimit: `Your internet connection has had all the test BNB we give out per day. Please try again tomorrow. ${OWN_WALLET}`,
  dayLimit: `All of today's test BNB has been given out. Please try again tomorrow. ${OWN_WALLET}`,
  off: `This site is not set up to send test BNB. ${OWN_WALLET}`,
  low: `Our supply of test BNB has run low, so we cannot send any right now. ${OWN_WALLET}`,
  busy: 'Many people are asking for test BNB at once. Please try again in a minute.',
  noAnswer: 'BSC testnet is not answering, so we cannot send test BNB right now. Please try again in a minute.',
  refused: 'BSC testnet did not take our transfer of test BNB. Please try again in a minute.',
  tableSite: 'Invite links can only be made and used on the Netroom site itself.',
  tableGone: 'This invite link is no longer valid. Links work for one day. Ask for a new one.',
  tableFull: 'All ten seats at this table are taken.',
  tableLimit: 'Too many invite links were made from your internet connection today. You can still type the addresses.',
  badCard: 'This page sent something the site does not understand. Please reload it.',
  broken: 'Something went wrong on our side. Please try again in a minute.',
} as const;

export interface Reply {
  status: number;
  body: { hash: string } | { error: string };
  /** Seconds until asking again can help. */
  retryAfter?: number;
}

export const refuse = (status: number, error: string, retryAfter?: number): Reply => ({ status, body: { error }, retryAfter });

export function json(status: number, body: object, more: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { ...siteHeaders(), 'Cache-Control': 'no-store', ...more } });
}
