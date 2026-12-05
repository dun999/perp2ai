'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { usd, usdCompact } from '@/lib/fmt';
import type { RevenueDTO } from '@/lib/types';
import s from './term.module.css';

const DAY = 86_400;

/** Income per bucket. The last seven days, which the index is built from, are green. */
export function RevenueBars({ rev }: { rev: RevenueDTO }) {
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
    const bw = Math.max(1, slot * (pts.length > 60 ? 0.8 : 0.7));
    const Y = (v: number) => (1 - v / hi) * (h - bottom);
    const weekFrom = rev.to - 7 * DAY;
    const bars = pts.map((p, i) => ({ x: i * slot + (slot - bw) / 2, y: Y(vals[i]), w: bw, h: h - bottom - Y(vals[i]), week: p.t + (rev.interval === 'day' ? DAY : 3600) > weekFrom }));
    const ticks = [0.5, 1].map((f) => (hi / 1.08) * f);
    const labelEvery = Math.ceil(pts.length / Math.max(2, Math.floor((w - right) / 70)));
    return { bars, Y, ticks, slot, right, bottom, labelEvery, h };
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
          {g.bars.map((b, i) => (
            <rect key={i} className={hover === i ? s.on : b.week ? s.week : s.old} x={b.x} y={b.y} width={b.w} height={Math.max(0, b.h)} />
          ))}
          {rev.series.map((pt, i) =>
            i % g.labelEvery === 0 ? (
              <text key={pt.t} x={i * g.slot} y={g.h - 4}>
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
            {p.payments} payments · {p.payers} payers
          </span>
        </div>
      )}
    </div>
  );
}
