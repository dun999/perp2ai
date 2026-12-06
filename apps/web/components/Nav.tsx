import Link from 'next/link';

/**
 * The landing page's menu, after Hyperliquid's: every item is its own button tile, floating over the
 * page with no bar behind it. The logo glyph sits where the app bar has it (20px from the left).
 */
export function Nav() {
  return (
    <header className="home-nav">
      <nav className="hn-group" aria-label="Main">
        <Link className="hn-tile hn-logo" href="/" aria-label="Perp2AI home" aria-current="page">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/perp2ai-wordmark-ink.svg" alt="Perp2AI" width={93} height={22} />
        </Link>
        <Link className="hn-tile hn-sec" href="/#how">How it works</Link>
        <Link className="hn-tile hn-sec" href="/#security">Safeguards</Link>
        <Link className="hn-tile hn-sec" href="/#agents">Participants</Link>
      </nav>
      <div className="hn-group">
        <Link className="hn-tile" href="/agents">Build</Link>
        <Link className="hn-tile hn-trade" href="/markets">Trade</Link>
      </div>
    </header>
  );
}
