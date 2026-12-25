import { ProblemNote, Spinner } from '../../ui/bits';
import type { Wallet } from '../../chain/wallet';
import type { MyBook } from './useMyBook';

/** Everything about reading: the button for browser wallets, the wait, and what to do if it fails. */
export function ReadNote({ book, wallet, what = 'my lines', relayerNote }: { book: MyBook; wallet: Wallet; what?: string; relayerNote?: string }) {
  const { reader, unread } = book;
  if (!unread.length) return null;
  const read = () => void reader.read(unread);
  if (reader.busy) {
    return (
      <p className="actions small muted">
        <Spinner /> Asking Zama's network to open your lines for you…
      </p>
    );
  }
  if (reader.problem) {
    return (
      <>
        <ProblemNote problem={reader.problem} onRetry={read} />
        {reader.problem.relayer && relayerNote && <p className="small muted">{relayerNote}</p>}
      </>
    );
  }
  if (wallet.kind === 'guest') return null;
  return (
    <p>
      <button className="button plain" onClick={read}>
        Read {what} (one signature, no fee)
      </button>
    </p>
  );
}
