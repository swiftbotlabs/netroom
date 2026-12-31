import { lazy, Suspense, type ReactNode } from 'react';
import { deployment, REPO } from './chain/config';
import { SHOWCASE } from './lib/showcase';
import { Link, usePath } from './lib/router';
import { SessionProvider } from './lib/session';
import { Home } from './pages/Home';
import { AddressLink, Spinner } from './ui/bits';
import { Mark } from './ui/Mark';
import { WalletButton } from './ui/WalletButton';

const Practice = lazy(() => import('./pages/Practice'));
const Rooms = lazy(() => import('./pages/Rooms'));
const Join = lazy(() => import('./pages/Join'));
const RoomPage = lazy(() => import('./pages/RoomPage'));
const Check = lazy(() => import('./pages/Check'));
const BreakIn = lazy(() => import('./pages/BreakIn'));
const Auditor = lazy(() => import('./pages/Auditor'));
const Privacy = lazy(() => import('./pages/Privacy'));


function page(path: string): ReactNode {
  if (path === '/') return <Home />;
  if (path === '/practice') return <Practice />;
  if (path === '/rooms') return <Rooms />;
  if (path === '/auditor') return <Auditor />;
  if (path === '/privacy') return <Privacy />;
  if (path === '/break-in') return <BreakIn id={SHOWCASE.id} />;
  const [, table] = /^\/join\/([0-9a-f]{32})$/.exec(path) ?? [];
  if (table) return <Join key={table} id={table} />;
  const [, kind, id] = /^\/(room|check|break-in)\/(\d{1,9})$/.exec(path) ?? [];
  if (kind === 'room') return <RoomPage key={id} id={BigInt(id)} />;
  if (kind === 'break-in') return <BreakIn key={id} id={BigInt(id)} />;
  if (kind === 'check') return <Check key={id} id={BigInt(id)} />;
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>There is nothing here</h1>
        <p>
          <Link href="/">Go to the start page</Link>
        </p>
      </div>
    </div>
  );
}

function Shell() {
  const path = usePath();
  const link = (href: string, label: string) => (
    <Link href={href} aria-current={path === href || path.startsWith(`${href}/`) ? 'page' : undefined}>
      {label}
    </Link>
  );
  return (
    <>
      <header className="top">
        <div className="wrap">
          <Link href="/" className="brand">
            <Mark />
            Netroom
          </Link>
          <nav aria-label="Main">
            {link('/practice', 'Try it')}
            {link('/break-in', 'Break in')}
            {link('/rooms', 'Rooms')}
            {link('/privacy', 'Who sees what')}
          </nav>
          <span className="testnet">BSC testnet</span>
          <WalletButton />
        </div>
      </header>
      <main>
        <Suspense
          fallback={
            <div className="wrap work">
              <Spinner />
            </div>
          }
        >
          {page(path)}
        </Suspense>
      </main>
      <footer>
        <div className="wrap">
          <p>Netroom runs on BNB Smart Chain testnet with test money. The contracts have not been audited.</p>
          <div className="links">
            <a href={REPO}>Source code</a>
            {deployment && <AddressLink address={deployment.netroom}>Netroom contract</AddressLink>}
            {deployment && <AddressLink address={deployment.token}>cUSDC (Zama's test token)</AddressLink>}
            <Link href="/auditor">Auditor view</Link>
            <a href="https://docs.zama.org/protocol">Zama Protocol</a>
          </div>
        </div>
      </footer>
    </>
  );
}

export function App() {
  return (
    <SessionProvider>
      <Shell />
    </SessionProvider>
  );
}
