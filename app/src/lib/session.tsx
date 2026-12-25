import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { isAddressEqual, type Address } from 'viem';
import { practiceFirms } from '../chain/netroom';
import { deployment } from '../chain/config';
import { connectInstalled, disconnect, openGuest as openGuestWallet, reopen, type InstalledWallet, type Wallet } from '../chain/wallet';
import { shortAddress } from './money';

interface Session {
  wallet?: Wallet;
  /** False until we know whether a wallet was open last time. */
  ready: boolean;
  openGuest: () => Wallet;
  openInstalled: (choice: InstalledWallet) => Promise<Wallet | undefined>;
  close: () => void;
  /** A name for an address: You, a practice firm, a name saved in this browser, or a short address. */
  nameOf: (address: Address) => string;
  saveName: (address: Address, name: string) => void;
}

const Context = createContext<Session | undefined>(undefined);
const NAMES = 'netroom.names';
const FIRMS = ['Alder Mills', 'Birch Freight', 'Cedar Packaging', 'Dune Retail', 'Dune Retail'];

function savedNames(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(NAMES) ?? '{}');
  } catch {
    return {};
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState<Wallet>();
  const [ready, setReady] = useState(false);
  const [names, setNames] = useState(savedNames);
  const [firms, setFirms] = useState<readonly Address[]>([]);

  useEffect(() => {
    // Installed wallets announce themselves right after the page loads.
    const timer = setTimeout(() => {
      reopen()
        .then((found) => found && setWallet(found))
        .finally(() => setReady(true));
    }, 60);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (deployment) practiceFirms().then(setFirms, () => undefined);
  }, []);

  const nameOf = useCallback(
    (address: Address) => {
      if (wallet && isAddressEqual(wallet.address, address)) return 'You';
      const firm = firms.findIndex((f) => isAddressEqual(f, address));
      if (firm >= 0) return FIRMS[firm];
      return names[address.toLowerCase()] ?? shortAddress(address);
    },
    [wallet, firms, names],
  );

  const saveName = useCallback((address: Address, name: string) => {
    setNames((before) => {
      const after = { ...before };
      if (name.trim()) after[address.toLowerCase()] = name.trim().slice(0, 24);
      else delete after[address.toLowerCase()];
      try {
        localStorage.setItem(NAMES, JSON.stringify(after));
      } catch {
        /* names last as long as the page */
      }
      return after;
    });
  }, []);

  const value = useMemo<Session>(
    () => ({
      wallet,
      ready,
      openGuest: () => {
        const guest = openGuestWallet()!;
        setWallet(guest);
        return guest;
      },
      openInstalled: async (choice) => {
        const connected = await connectInstalled(choice);
        if (connected) setWallet(connected);
        return connected;
      },
      close: () => {
        disconnect();
        setWallet(undefined);
      },
      nameOf,
      saveName,
    }),
    [wallet, ready, nameOf, saveName],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSession() {
  const session = useContext(Context);
  if (!session) throw new Error('useSession needs a SessionProvider');
  return session;
}
