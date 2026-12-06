'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { usd, usdCompact } from '@/lib/fmt';
import type { RevenueDTO } from '@/lib/types';
import s from './term.module.css';

/** Fewest points shown, so a new agent's first hours keep a sensible spacing. */
const MIN_SLOTS = { hour: 24, day: 7 } as const;

/** Revenue per hour or per day as a line, from the agent's first payment (empty time before it is not shown). */
export function RevenueBars({ rev: raw }: { rev: RevenueDTO }) {
  const rev = useMemo(() => {
    const first = raw.series.findIndex((p) => p.payments > 0);
    const keep = Math.max(MIN_SLOTS[raw.interval === 'day' ? 'day' : 'hour'], raw.series.length - Math.max(0, first));
    return { ...raw, series: raw.series.slice(Math.max(0, raw.series.length - keep)) };
  }, [raw]);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const g = useMemo(() => {
    const { w, h } = size;
    const pts = rev.series;
    if (!w || !h || !pts.length) return null;
    const right = 46;
    const bottom = 18;
    const vals = pts.map((p) => Number(p.revenue) / 1e6);
    const hi = Math.max(1, ...vals) * 1.08;
    const slot = (w - right) / pts.length;
    const Y = (v: number) => 8 + (1 - v / hi) * (h - bottom - 8);
    const X = (i: number) => (i + 0.5) * slot;
    const xy = vals.map((v, i) => [X(i), Y(v)] as const);
    const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
    const base = h - bottom;
    const area = `${line}L${X(pts.length - 1).toFixed(1)},${base}L${X(0).toFixed(1)},${base}Z`;
    const ticks = [0.5, 1].map((f) => (hi / 1.08) * f);
    const labelEvery = Math.ceil(pts.length / Math.max(2, Math.floor((w - right) / 70)));
    return { xy, line, area, base, Y, X, ticks, slot, right, bottom, labelEvery, h };
  }, [size, rev]);

  const fmtT = (t: number) => {
    const d = new Date(t * 1000);
    return rev.interval === 'day'
      ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
      : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });
  };

  const p = hover !== null ? rev.series[hover] : null;
  return (
    <div
      ref={box}
      className={s.bars}
      onPointerMove={(e) => {
        if (!g) return;
        const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
        const i = Math.floor(x / g.slot);
        setHover(i >= 0 && i < rev.series.length ? i : null);
      }}
      onPointerLeave={() => setHover(null)}
    >
      {g && (
        <svg width={size.w} height={size.h} role="img" aria-label={`${rev.name} revenue per ${rev.interval}`}>
          {g.ticks.map((v) => (
            <g key={v}>
              <line x1={0} x2={size.w - g.right} y1={g.Y(v)} y2={g.Y(v)} />
              <text x={size.w - g.right + 6} y={g.Y(v) + 3}>
                {v < 10 ? `$${v.toFixed(2)}` : usdCompact(v)}
              </text>
            </g>
          ))}
          <defs>
            <linearGradient id="rev-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" className={s.fillTop} />
              <stop offset="1" className={s.fillEnd} />
            </linearGradient>
          </defs>
          <path className={s.area} d={g.area} fill="url(#rev-fill)" />
          <path className={s.revLine} d={g.line} />
          {hover !== null && g.xy[hover] && (
            <>
              <line className={s.cross} x1={g.xy[hover][0]} x2={g.xy[hover][0]} y1={0} y2={g.base} />
              <circle className={s.dot} cx={g.xy[hover][0]} cy={g.xy[hover][1]} r={4} />
            </>
          )}
          {rev.series.map((pt, i) =>
            i % g.labelEvery === 0 && g.X(i) >= 36 && g.X(i) <= size.w - g.right - 36 ? (
              <text key={pt.t} x={g.X(i)} y={g.h - 4} textAnchor="middle">
                {fmtT(pt.t)}
              </text>
            ) : null,
          )}
        </svg>
      )}
      {p && g && (
        <div className={s.barTip} style={{ left: Math.min(Math.max((hover! + 0.5) * g.slot, 80), size.w - 80) }}>
          <span>{fmtT(p.t)} UTC</span>
          <span>{usd(p.revenue, 2)}</span>
          <span className={s.dim}>
            {p.payments} {p.payments === 1 ? 'payment' : 'payments'} from {p.payers} {p.payers === 1 ? 'customer' : 'customers'}
          </span>
        </div>
      )}
    </div>
  );
}
