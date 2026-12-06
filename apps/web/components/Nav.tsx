import Link from 'next/link';
import { Logo } from './Logo';

export function Nav({ current, wide = false }: { current?: 'markets' | 'agents' | 'list' | 'home'; wide?: boolean }) {
  return (
    <header className={`${current === 'home' ? 'home-nav' : 'app-nav'}${wide ? ' wide' : ''}`}>
      <div className="shell nav-inner">
        <Link className="wordmark" href="/" aria-label="Perp2AI home" aria-current={current === 'home' ? 'page' : undefined}>
          <Logo />
        </Link>
        <nav className="nav-links" aria-label="Main">
          <Link href="/markets" aria-current={current === 'markets' ? 'page' : undefined}>
            Markets
          </Link>
          <Link href="/agents" aria-current={current === 'agents' ? 'page' : undefined}>
            Agents
          </Link>
          <Link className="nav-how" href="/#how">How it works</Link>
        </nav>
        <Link className="nav-cta btn sm" href="/list" aria-current={current === 'list' ? 'page' : undefined}>
          List an agent <span aria-hidden="true">→</span>
        </Link>
      </div>
    </header>
  );
}
