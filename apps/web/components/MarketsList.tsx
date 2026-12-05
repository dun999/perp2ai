'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { pct, usd, usdCompact } from '@/lib/fmt';
import type { MarketsPayload } from '@/lib/types';

export function MarketsList({ initial }: { initial: MarketsPayload }) {
  const [data, setData] = useState(initial);
  useEffect(() => {
    const id = setInterval(async () => {
      try {
        const r = await fetch('/api/markets', { cache: 'no-store' });
        if (r.ok) setData(await r.json());
      } catch {}
    }, 4000);
    return () => clearInterval(id);
  }, []);

  return (
    <>
      <div className="page-head">
        <h1>Markets</h1>
        <div className="stats">
          <div className="stat">
            <b>{usdCompact(data.stats.weeklyRevenue)}</b>
            <span>weekly revenue indexed</span>
          </div>
          <div className="stat">
            <b>{usdCompact(data.stats.openInterest)}</b>
            <span>open interest</span>
          </div>
        </div>
      </div>
      {data.demo && <p className="banner">Sample markets. Start the local stack with pnpm dev to trade live.</p>}
      <div className="mkts" role="table" aria-label="Agent markets">
        <div className="mkt-row head" role="row">
          <span>Agent</span>
          <span className="num">Index, 7d revenue</span>
          <span className="num hide-m">Mark</span>
          <span className="num hide-m">Funding / hour</span>
          <span className="num hide-m">Max leverage</span>
          <span className="hide-m">Open interest vs cap</span>
        </div>
        {data.markets.map((m) => (
          <Link key={m.id} href={`/markets/${m.name}`} className="mkt-row" role="row">
            <span className="mkt-name">
              <b>{m.name}</b>
              {m.sponsored && <span className="tag ok">Sponsored</span>}
            </span>
            <span className="num">{usd(m.index)}</span>
            <span className="num mk hide-m">
              {usd(m.mark)} <span className="faint">{pct(m.premium, 1)}</span>
            </span>
            <span className="num hide-m">{pct(m.fundingRate, 3)}</span>
            <span className="num hide-m">{m.maxLeverage.toFixed(1)}×</span>
            <span className="oi hide-m">
              <span className="bar">
                <i style={{ width: `${Math.min(100, m.oiUsed * 100)}%` }} />
              </span>
              <span>
                {usdCompact(m.oiNotional)} of {usdCompact(m.index)}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </>
  );
}
