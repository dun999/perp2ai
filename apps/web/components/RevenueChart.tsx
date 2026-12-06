'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { pct, usd, usdCompact } from '@/lib/fmt';
import type { SeriesPoint, TradeDTO } from '@/lib/types';

interface Props {
  index: SeriesPoint[];
  mark: SeriesPoint[];
  trades?: TradeDTO[];
  /** fixed height in px; defaults to 260 on phones and 380 otherwise */
  height?: number;
}

/** Index (what the agent earned: ink, stepped) against mark (what traders expect: accent). */
export function RevenueChart({ index, mark, trades = [], height }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const H = Math.max(120, height ?? (W < 600 ? 260 : 380));

  const g = useMemo(() => {
    if (!W || index.length < 2) return null;
    const shown = trades.filter((t) => t.t >= index[0].t);
    const vals = [...index, ...mark].map((p) => Number(p.v) / 1e6).concat(shown.map((t) => Number(t.price) / 1e6));
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    const pad = Math.max((hi - lo) * 0.15, hi * 0.02, 0.01);
    lo -= pad;
    hi += pad;
    const t0 = index[0].t;
    const t1 = Math.max(index[index.length - 1].t, mark.at(-1)?.t ?? 0, shown.at(-1)?.t ?? 0);
    const right = W < 600 ? 52 : 68;
    const top = 8;
    const bottom = 32;
    const X = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * (W - right);
    const Y = (v: number) => top + (1 - (v - lo) / (hi - lo)) * (H - top - bottom);
    let step = `M0 ${Y(Number(index[0].v) / 1e6).toFixed(1)}`;
    for (let i = 1; i < index.length; i++) step += `H${X(index[i].t).toFixed(1)}V${Y(Number(index[i].v) / 1e6).toFixed(1)}`;
    step += `H${X(t1).toFixed(1)}`;
    const area = `${step}V${H - bottom}H0Z`;
    let markPath = mark.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)} ${Y(Number(p.v) / 1e6).toFixed(1)}`).join('');
    if (mark.length) markPath += `H${X(t1).toFixed(1)}`;
    const ticks = [0.2, 0.5, 0.8].map((f) => lo + (hi - lo) * f);
    // enough decimals that neighbouring labels differ, even on a flat line
    const gap = (hi - lo) * 0.3;
    const digits = gap >= 1 ? 0 : gap >= 0.1 ? 1 : 2;
    const tickLabel = (v: number) => (v >= 10_000 ? usdCompact(v) : usd(v, digits));
    const days = Math.round((t1 - t0) / 86_400);
    return { X, Y, step, area, markPath, ticks, tickLabel, days, t0, t1, right, bottom, shown };
  }, [W, H, index, mark, trades]);

  const onMove = (e: React.PointerEvent) => {
    if (!g) return;
    const x = e.clientX - (e.currentTarget as HTMLElement).getBoundingClientRect().left;
    const t = g.t0 + (x / (W - g.right)) * (g.t1 - g.t0);
    let best = 0;
    for (let i = 0; i < index.length; i++) if (Math.abs(index[i].t - t) < Math.abs(index[best].t - t)) best = i;
    setHover(best);
  };

  const point = hover !== null ? index[hover] : undefined;
  const iv = Number(point?.v ?? 0);
  const mv = hover !== null ? Number(mark[Math.min(hover, mark.length - 1)]?.v ?? 0) : 0;
  const lastI = index[index.length - 1];
  const lastM = mark[mark.length - 1];

  return (
    <div ref={box} className="chart" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      {!g ? (
        <p className="note" style={{ height: H }}>
          {index.length < 2 ? 'Waiting for the first index reports.' : ''}
        </p>
      ) : (
        <svg height={H} role="img" aria-label="Index and mark over time">
          <path className="area" d={g.area} />
          {g.ticks.map((v) => (
            <Fragment key={v}>
              <line className="gridline" x1={0} x2={W - g.right} y1={g.Y(v)} y2={g.Y(v)} />
              <text x={W - 1} y={g.Y(v) + 4} textAnchor="end">{g.tickLabel(v)}</text>
            </Fragment>
          ))}
          <path className="ix" d={g.step} />
          {lastM && <path className="mk" d={g.markPath} />}
          {g.shown.map((t) => (
            <circle key={t.tx} className={BigInt(t.size) > 0n ? 'buy' : 'sell'} cx={g.X(t.t)} cy={g.Y(Number(t.price) / 1e6)} r="3" />
          ))}
          <rect className="dot-ix" x={g.X(g.t1) - 3.5} y={g.Y(Number(lastI.v) / 1e6) - 3.5} width="7" height="7" />
          {lastM && <rect className="dot-mk" x={g.X(g.t1) - 3.5} y={g.Y(Number(lastM.v) / 1e6) - 3.5} width="7" height="7" />}
          <text x={0} y={H - 10}>
            {g.days > 1 ? `${g.days} days ago` : g.days === 1 ? '1 day ago' : 'listing'}
          </text>
          <text x={g.X(g.t1)} y={H - 10} textAnchor="end">
            now
          </text>
          {point && <line className="guide" x1={g.X(point.t)} x2={g.X(point.t)} y1={0} y2={H - g.bottom} />}
        </svg>
      )}
      {g && point && (
        <div className="chart-tip" style={{ left: Math.min(Math.max(g.X(point.t), 90), W - 90) }}>
          <span>{new Date(point.t * 1000).toISOString().slice(5, 16).replace('T', ' ')}</span>
          <span>index {usd(iv)}</span>
          {mv > 0 && <span className="mk">mark {usd(mv)}</span>}
          {mv > 0 && iv > 0 && <span>premium {pct((mv - iv) / iv)}</span>}
        </div>
      )}
    </div>
  );
}
