import { BaseError, ContractFunctionRevertedError, HttpRequestError, RpcRequestError, TimeoutError, UserRejectedRequestError } from 'viem';
import { LOCAL } from './config';

/** What the contracts say when they refuse, in words a member can act on. */
const REASONS: Record<string, string> = {
  BadSize: 'A room needs 3 to 10 members.',
  BadMember: 'One of the members is listed twice or is not a usable address.',
  BadDeadline: 'The deadline has to be in the future and at most 30 days away.',
  TooFewToPublish: 'Totals can only be published for four members or more.',
  NotMember: 'This wallet is not a member of this room.',
  NotOpen: 'This room is already finished.',
  DeadlinePassed: 'The deadline for this room has passed.',
  RowsAreFrozen: 'These debts can no longer be changed, because somebody has paid in or they were carried over from an earlier room.',
  RowsMissing: 'Not every member has entered its debts yet.',
  RowsChanged: 'A member changed its debts while you were looking. Check the new amounts and agree again.',
  NotOperator: 'Netroom may not collect your payment yet. Allow it first.',
  NotEveryoneFunded: 'Not every member has paid in yet.',
  EveryoneFunded: 'Everyone has paid in, so the room can be settled instead.',
  MembersOnlyUntil: 'Only members can do this before the deadline.',
  StillOpen: 'This room is still open.',
  AlreadyCarriedOver: 'This room was already started again. The new room is finished, fully paid in, or you are not in it.',
  CarryOverFrom: 'This room was itself a second try. Start again from the room before it.',
  CallerNotKept: 'You have to be one of the members that stay.',
  NothingToRecord: 'There are no totals to record for this room.',
  NothingHeld: 'Nothing is waiting for you.',
  TokenUnavailable: 'cUSDC is refusing transfers right now. The room is untouched, so try again later.',
  VisitorFirst: 'The practice firms pay after you do.',
  NotPractice: 'This is not a practice room.',
};

export interface Problem {
  title: string;
  detail?: string;
  /** Set when Zama's relayer did not answer: the chain part worked, only reading is delayed. */
  relayer?: boolean;
  /** Set when the visitor pressed cancel in their wallet. */
  cancelled?: boolean;
}

/** Said in the same words wherever we notice it: our own nodes, not Zama's service and not the transaction. */
const NO_NODE_ANSWERED: Problem = {
  title: 'No test-network node answered.',
  detail: 'The BSC testnet nodes this page uses are not answering. Please try again in a few minutes.',
};

export function explain(error: unknown): Problem {
  if (LOCAL) console.warn('explain', error, (error as { cause?: unknown })?.cause);
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return { title: 'Cancelled in your wallet.', cancelled: true };
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    const name = revert?.data?.errorName;
    if (name && REASONS[name]) return { title: REASONS[name] };
    if (/insufficient funds|enough funds/i.test(error.message)) {
      return { title: 'This wallet has no test BNB for the network fee.', detail: error.shortMessage };
    }
    if (/nonce/i.test(error.message)) return { title: 'The network is catching up. Please try again.', detail: error.shortMessage };
    // Every node refused the connection or timed out, and none of them answered at all: that is the network this
    // page talks to, not Zama's service and not the transaction.
    const reached = error.walk((e) => e instanceof RpcRequestError);
    const unreachable = error.walk((e) => e instanceof HttpRequestError || e instanceof TimeoutError);
    if (!reached && unreachable) return NO_NODE_ANSWERED;
    return { title: 'The network refused this step.', detail: error.shortMessage };
  }
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string })?.code ?? '';
  // A node of ours being unreachable is not an outage of Zama's service, and used to be reported as one.
  if (code === 'NO_NODE') return NO_NODE_ANSWERED;
  if (code === 'SIGNING_REJECTED') return { title: 'Cancelled in your wallet.', cancelled: true };
  // The settlement is in, but the node we read hasn't caught up to its block, so the sealed totals aren't there yet.
  // This is the chain catching up, not Zama — never name Zama here.
  if (code === 'CHAIN_LAG') return { title: 'The settlement is still showing up on the network.', detail: 'Everyone has been paid. The two totals appear as soon as the network catches up; the page keeps trying.' };
  const reading = /DECRYPT|PROPAGAT/.test(code) || /decrypt|readiness|ciphertext|gateway/i.test(message);
  if (reading || /RELAYER|ENCRYPTION/.test(code) || /relayer|timed? ?out/i.test(message)) {
    return {
      title: reading ? "Zama's testnet can't open sealed values right now." : "Zama's testnet relayer is not answering.",
      detail: reading
        ? 'What you did on chain is done and safe. The amounts stay sealed until reading works again.'
        : 'Nothing was sent. Please try again in a few minutes.',
      relayer: true,
    };
  }
  // The gas tap's own sentences (worker SAY) are already plain: lead with what happened and keep "try again tomorrow /
  // use your own wallet with test BNB" as the detail, so a visitor — or a judge behind a shared office address whose
  // day's free test gas is used up — sees it clearly instead of a bare "That did not work."
  if (/test BNB/i.test(message)) {
    const [first, ...rest] = message.split(/(?<=\.)\s+/);
    return { title: first, detail: rest.join(' ') || undefined };
  }
  return { title: 'That did not work.', detail: message.slice(0, 200) };
}
