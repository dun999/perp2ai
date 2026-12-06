'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { errText, useWallet } from './Wallet';

type Page = 'trade' | 'list' | 'api';

const LINKS: { id: Page; href: string; label: string }[] = [
  { id: 'trade', href: '/markets', label: 'Trade' },
  { id: 'list', href: '/list', label: 'List an agent' },
  { id: 'api', href: '/agents', label: 'Agent API' },
];

/** The app's own top bar (markets, listing, agent API). The landing page keeps its marketing menu. */
export function AppNav({ current, action }: { current: Page; action?: React.ReactNode }) {
  return (
    <header className="appbar">
      <Link className="appbar-logo" href="/" aria-label="Perp2AI home">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/perp2ai-wordmark-ink.svg" alt="Perp2AI" width={93} height={22} />
      </Link>
      <nav className="appbar-links" aria-label="App">
        {LINKS.map((l) => (
          <Link key={l.id} href={l.href} aria-current={current === l.id ? 'page' : undefined}>
            {l.label}
          </Link>
        ))}
      </nav>
      <div className="appbar-right">
        <Network />
        {action}
        <Account />
      </div>
    </header>
  );
}

function Network() {
  const w = useWallet();
  return <span className="appbar-net">{w.cfg.local ? 'Local test chain' : 'Hedera testnet'}</span>;
}

function Account() {
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  if (!w.address) {
    const connect = async () => {
      setErr(null);
      try {
        if (w.cfg.local) w.connectLocal();
        else await w.connectBrowser();
      } catch (e) {
        setErr(errText(e));
      }
    };
    return (
      <div className="appbar-account">
        <button className="appbar-connect" onClick={connect}>
          Connect
        </button>
        {err && <p className="appbar-pop appbar-err">{err}</p>}
      </div>
    );
  }

  return (
    <div className="appbar-account" ref={box}>
      <button className="appbar-addr" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {w.address.slice(0, 6)}…{w.address.slice(-4)}
      </button>
      {open && (
        <div className="appbar-pop">
          <span className="appbar-full">{w.address}</span>
          <button
            onClick={() => {
              w.disconnect();
              setOpen(false);
            }}
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}
