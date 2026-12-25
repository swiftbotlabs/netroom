import { isAddressEqual } from 'viem';
import { deployment } from '../chain/config';
import { Link } from '../lib/router';
import { useSession } from '../lib/session';
import { useRoom } from '../lib/useRoom';
import { ProblemNote, Spinner } from '../ui/bits';
import './room.css';
import { MemberRoom } from './room/MemberRoom';
import { OutsideRoom } from './room/OutsideRoom';
import { NotDeployed } from './room/parts';

export default function RoomPage({ id }: { id: bigint }) {
  const { wallet, ready } = useSession();
  const { room, missing, problem, refresh } = useRoom(deployment ? id : undefined);
  if (!deployment) return <NotDeployed />;

  if (missing) {
    return (
      <div className="wrap work">
        <div className="work-head">
          <h1>There is no room {String(id)}</h1>
          <p>
            Check the link you were sent, or <Link href="/rooms">see your own rooms</Link>.
          </p>
        </div>
      </div>
    );
  }
  if (!room || !ready) return <div className="wrap work">{problem ? <ProblemNote problem={problem} onRetry={() => void refresh()} /> : <Spinner />}</div>;

  const seat = wallet ? room.members.findIndex((member) => isAddressEqual(member, wallet.address)) : -1;
  return (
    <>
      {problem && (
        <div className="wrap stale" role="status">
          <p className="notice wait">The network is not answering right now. What you see may be a little old.</p>
        </div>
      )}
      {wallet && seat >= 0 ? (
        <MemberRoom key={wallet.address} room={room} seat={seat} wallet={wallet} refresh={refresh} />
      ) : (
        <OutsideRoom room={room} wallet={wallet} refresh={refresh} />
      )}
    </>
  );
}
