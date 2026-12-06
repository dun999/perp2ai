import Link from 'next/link';

/**
 * The landing page's menu, after Hyperliquid's: the logo and each section as a rounded tile, Build
 * (the agent API) and Trade (the app) on the right. The logo sits exactly where the app bar has it.
 */
export function Nav() {
  return (
    <header className="home-nav">
      <Link className="hn-tile hn-logo" href="/" aria-label="Perp2AI home" aria-current="page">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/perp2ai-wordmark-ink.svg" alt="Perp2AI" width={93} height={22} />
      </Link>
      <nav className="hn-links" aria-label="Main">
        <Link className="hn-tile" href="/#how">How it works</Link>
        <Link className="hn-tile" href="/#security">Safeguards</Link>
        <Link className="hn-tile" href="/#agents">Participants</Link>
      </nav>
      <div className="hn-actions">
        <Link className="hn-tile" href="/agents">Build</Link>
        <Link className="hn-tile hn-trade" href="/markets">Trade</Link>
      </div>
    </header>
  );
}
