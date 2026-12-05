import Link from 'next/link';
import s from './term.module.css';

export function TermBar({ current, live, chainId, children }: { current: 'markets' | 'agents'; live: boolean; chainId: number; children?: React.ReactNode }) {
  return (
    <header className={s.bar}>
      <Link className={s.brand} href="/" aria-label="Perp2AI home">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/perp2ai-wordmark.svg" alt="Perp2AI" width={80} height={19} />
      </Link>
      <nav className={s.nav} aria-label="Terminal">
        <Link href="/markets" aria-current={current === 'markets' ? 'page' : undefined}>
          Markets
        </Link>
        <Link href="/agents" aria-current={current === 'agents' ? 'page' : undefined}>
          Agents
        </Link>
        <Link href="/agents#api">API</Link>
        <Link href="/list">List</Link>
      </nav>
      <div className={s.barRight}>
        {children}
        <span className={s.chain}>chain {chainId}</span>
        <span className={`${s.dot} ${live ? '' : s.sample}`}>{live ? 'live' : 'sample data'}</span>
      </div>
    </header>
  );
}
