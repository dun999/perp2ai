import Link from 'next/link';
import { Logo } from './Logo';

export function Nav({ current }: { current?: 'markets' | 'list' | 'home' }) {
  return (
    <header className={current === 'home' ? 'home-nav' : 'app-nav'}>
      <div className="shell nav-inner">
        <Link className="wordmark" href="/" aria-label="Perp2AI home" aria-current={current === 'home' ? 'page' : undefined}>
          <Logo />
        </Link>
        <nav className="nav-links" aria-label="Main">
          <Link href="/markets" aria-current={current === 'markets' ? 'page' : undefined}>
            Markets
          </Link>
          <Link href="/agents">Agents</Link>
          <Link className="nav-how" href="/#how">How it works</Link>
        </nav>
        <Link className="nav-cta btn sm" href="/list" aria-current={current === 'list' ? 'page' : undefined}>
          List an agent <span aria-hidden="true">→</span>
        </Link>
      </div>
    </header>
  );
}
