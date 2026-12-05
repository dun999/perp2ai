'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { RevenueChart } from './RevenueChart';
import { TradePanel } from './TradePanel';
import { ago, pct, short, units, usd, usdCompact } from '@/lib/fmt';
import type { DetailPayload } from '@/lib/types';

export function MarketView({ initial }: { initial: DetailPayload }) {
  const [d, setD] = useState(initial);
  const m = d.market;

  useEffect(() => {
    const id = setInterval(async () => {
      try {
        const r = await fetch(`/api/markets/${encodeURIComponent(m.name)}`, { cache: 'no-store' });
        if (r.ok) setD(await r.json());
      } catch {}
    }, 5000);
    return () => clearInterval(id);
  }, [m.name]);

  const records = [
    ['addr', d.records.addr],
    ['owner', d.records.owner],
    ['perp2ai.service', d.records.service],
    ['perp2ai.hedge', d.records.hedge],
    ['perp2ai.index', d.records.index ? usd(d.records.index) : null],
    ['perp2ai.mark', d.records.mark ? usd(d.records.mark) : null],
  ].filter(([, v]) => v) as [string, string][];

  return (
    <div className="market">
      <div>
        <Link className="market-back" href="/markets">← Markets</Link>
        <div className="market-title">
          <h1>{m.name}</h1>
          {m.sponsored && <span className="tag ok">Sponsored listing</span>}
          {d.demo && <span className="tag warn">Sample data</span>}
        </div>

        <div className="figs">
          <div>
            <div className="fig-v">{usd(m.index)}</div>
            <div className="fig-l">Index, 7-day outside revenue</div>
          </div>
          <div>
            <div className="fig-v mk">{usd(m.mark)}</div>
            <div className="fig-l">Mark, {pct(m.premium, 1)} vs index</div>
          </div>
          <div>
            <div className="fig-v">{pct(m.fundingRate, 3)}</div>
            <div className="fig-l">Funding this hour, {m.fundingRate >= 0 ? 'longs pay' : 'shorts pay'}</div>
          </div>
        </div>

        <div className="legend">
          <span className="key">Index</span>
          <span className="key mk">Mark</span>
          <span>
            <span className="up">●</span> buys <span className="down">●</span> sells
          </span>
        </div>
        <RevenueChart index={d.index} mark={d.mark} trades={d.trades} />
        <div className="figs secondary-figs">
          <div>
            <div className="fig-v">{usdCompact(m.oiNotional)}</div>
            <div className="fig-l">Open interest, cap {usdCompact(m.index)}</div>
          </div>
          <div>
            <div className="fig-v">{m.maxLeverage.toFixed(1)}×</div>
            <div className="fig-l">Max leverage, from volatility</div>
          </div>
          <div>
            <div className="fig-v">{m.payers}</div>
            <div className="fig-l">Outside payers counted</div>
          </div>
        </div>

        {records.length > 0 && (
          <>
            <h2 className="sub-title">ENS records</h2>
            <dl className="records">
              {records.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd className="mono">{v}</dd>
                </div>
              ))}
            </dl>
          </>
        )}

        {d.makers.length > 0 && (
          <>
            <h2 className="sub-title">Market makers</h2>
            <dl className="records">
              {d.makers.map((mk) => (
                <div key={mk.address}>
                  <dt>{mk.name}</dt>
                  <dd className="mono">
                    {mk.verified ? <span className="up">ENS verified</span> : <span className="down">ENS mismatch</span>} · {short(mk.address)} · {mk.endpoint ?? 'no endpoint'}
                  </dd>
                </div>
              ))}
            </dl>
          </>
        )}

        {d.trades.length > 0 && (
          <>
            <h2 className="sub-title">Recent trades</h2>
            <div className="trades">
              {[...d.trades].reverse().slice(0, 14).map((t) => {
                const buy = BigInt(t.size) > 0n;
                return (
                  <div className="trade" key={t.tx}>
                    <span className="faint">{ago(t.t, d.now)}</span>
                    <span className={buy ? 'up' : 'down'}>{buy ? 'buy' : 'sell'}</span>
                    <span>{units(t.size.replace('-', ''))}</span>
                    <span>{usd(t.price)}</span>
                    <span className="faint">{short(t.taker)}</span>
                  </div>
                );
              })}
            </div>
          </>
        )}
        <p className="note" style={{ marginTop: 24 }}>Index updated {ago(m.updatedAt, d.now)} by the median of independent indexers.</p>
      </div>
      <aside className="side" aria-label="Trade">
        <TradePanel market={m} demo={d.demo} />
      </aside>
    </div>
  );
}
