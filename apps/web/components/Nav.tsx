import Link from 'next/link';

/**
 * The landing page's menu, after Hyperliquid's: the logo and section links as plain text, Build
 * (the agent API) and Trade (the app) as the only buttons. The logo sits exactly where the app bar has it.
 */
export function Nav() {
  return (
    <header className="home-nav">
      <Link className="hn-logo" href="/" aria-label="Perp2AI home" aria-current="page">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/perp2ai-wordmark-ink.svg" alt="Perp2AI" width={93} height={22} />
      </Link>
      <nav className="hn-links" aria-label="Main">
        <Link className="hn-link" href="/#how">How it works</Link>
        <Link className="hn-link" href="/#security">Safeguards</Link>
        <Link className="hn-link" href="/#agents">Participants</Link>
      </nav>
      <div className="hn-actions">
        <Link className="hn-btn" href="/agents">Build</Link>
        <Link className="hn-btn hn-trade" href="/markets">Trade</Link>
      </div>
    </header>
  );
}
