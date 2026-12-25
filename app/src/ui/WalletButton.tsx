import { useEffect, useState } from 'react';
import { explain, type Problem } from '../chain/errors';
import { installedWallets, type InstalledWallet } from '../chain/wallet';
import { shortAddress } from '../lib/money';
import { useSession } from '../lib/session';
import { Modal, ProblemNote } from './bits';

export function WalletButton({ label = 'Open a wallet', className = 'button compact plain' }: { label?: string; className?: string }) {
  const { wallet, close, openGuest, openInstalled } = useSession();
  const [open, setOpen] = useState(false);
  const [choices, setChoices] = useState<InstalledWallet[]>([]);
  const [problem, setProblem] = useState<Problem>();

  useEffect(() => {
    if (open) {
      setChoices(installedWallets());
      setProblem(undefined);
    }
  }, [open]);

  return (
    <>
      <button className={wallet ? 'button compact plain' : className} onClick={() => setOpen(true)}>
        {wallet ? <span className="mono">{shortAddress(wallet.address)}</span> : label}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title={wallet ? wallet.name : 'Open a wallet'}>
        {wallet ? (
          <>
            <p className="mono small" style={{ overflowWrap: 'anywhere' }}>
              {wallet.address}
            </p>
            {wallet.kind === 'guest' && (
              <p className="small muted">
                A throwaway wallet whose key is stored in this browser only. It holds test money. Never send real money to it.
              </p>
            )}
            <button
              className="button plain"
              onClick={() => {
                close();
                setOpen(false);
              }}
            >
              Close this wallet
            </button>
          </>
        ) : (
          <>
            <button
              className="button"
              onClick={() => {
                openGuest();
                setOpen(false);
              }}
            >
              Use a guest wallet
            </button>
            <p className="small muted">No install and no sign-up. We make a throwaway key in this browser and pay its test gas.</p>
            {choices.map((choice) => (
              <button
                key={choice.id}
                className="button plain"
                onClick={async () => {
                  try {
                    if (await openInstalled(choice)) setOpen(false);
                  } catch (error) {
                    setProblem(explain(error));
                  }
                }}
              >
                {choice.icon && <img src={choice.icon} alt="" width="22" height="22" />}
                {choice.name}
              </button>
            ))}
            {!choices.length && <p className="small muted">No wallet extension found in this browser.</p>}
            <ProblemNote problem={problem} />
          </>
        )}
      </Modal>
    </>
  );
}
