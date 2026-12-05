import Link from 'next/link';
import s from './term.module.css';

const NETWORK: Record<number, string> = { 296: 'Hedera testnet', 295: 'Hedera', 31337: 'Local chain' };

export function TermBar({ current, live, chainId }: { current: 'markets' | 'agents'; live: boolean; chainId: number }) {
  return (
    <header className={s.bar}>
      <Link className={s.brand} href="/" aria-label="Perp2AI home">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/perp2ai-wordmark.svg" alt="Perp2AI" width={80} height={19} />
      </Link>
      <nav className={s.nav} aria-label="Main">
        <Link href="/markets" aria-current={current === 'markets' ? 'page' : undefined}>
          Markets
        </Link>
        <Link href="/agents" aria-current={current === 'agents' ? 'page' : undefined}>
          Agents
        </Link>
        <Link href="/agents#api">API</Link>
        <Link href="/list">List an agent</Link>
      </nav>
      <div className={s.barRight}>
        <span className={`${s.dot} ${live ? '' : s.sample}`}>{live ? (NETWORK[chainId] ?? `Chain ${chainId}`) : 'Sample data'}</span>
      </div>
    </header>
  );
}
