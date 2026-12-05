'use client';

import { useEffect, useRef, useState } from 'react';
import { usd } from '@/lib/fmt';
import s from './term.module.css';

export interface PickerRow {
  name: string;
  trading: boolean;
  /** revenue over the last 7 days in USDC base units; null when the picker should read it itself */
  revenue: string | null;
}

const label = (name: string) => name.split('.')[0];

/** The agent name in the market header; opens a searchable list of every agent. */
export function AgentPicker({ current, rows, onPick }: { current: string; rows: PickerRow[]; onPick(name: string): void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [rev, setRev] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
      const t = e.target as HTMLElement;
      if (e.key === '/' && !t.closest('input, textarea, select, [contenteditable]')) {
        e.preventDefault();
        setOpen(true);
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setQ('');
    input.current?.focus();
    // agents that are not trading yet: read their last 7 days once, when the list first opens
    for (const r of rows) {
      if (r.revenue !== null || asked.current.has(r.name)) continue;
      asked.current.add(r.name);
      fetch(`/api/v1/agents/${r.name}/revenue?interval=day&days=7`)
        .then((x) => (x.ok ? x.json() : null))
        .then((j) => j && setRev((p) => ({ ...p, [r.name]: j.totals.trailing7d })))
        .catch(() => undefined);
    }
  }, [open, rows]);

  const shown = rows.filter((r) => r.name.includes(q.trim().toLowerCase()));
  const pick = (name: string) => {
    onPick(name);
    setOpen(false);
  };

  return (
    <div className={s.picker} ref={box}>
      <button className={s.pickerBtn} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className={s.avatar} aria-hidden="true">
          {(label(current)[0] ?? '?').toUpperCase()}
        </span>
        <b>{current ? label(current) : 'Choose an agent'}</b>
        {current && <small>{current.slice(current.indexOf('.'))}</small>}
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {open && (
        <div className={s.pop} role="dialog" aria-label="Choose an agent">
          <input
            ref={input}
            className={s.search}
            placeholder="Search agents"
            value={q}
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && shown[0] && pick(shown[0].name)}
          />
          <div className={s.popHead} aria-hidden="true">
            <span>Agent</span>
            <span>Revenue, 7 days</span>
            <span>Status</span>
          </div>
          <div role="listbox" aria-label="Agents">
            {shown.map((r) => {
              const v = r.revenue ?? rev[r.name];
              return (
                <button key={r.name} className={s.popRow} role="option" aria-selected={r.name === current} onClick={() => pick(r.name)}>
                  <span>
                    <b>{label(r.name)}</b>
                  </span>
                  <span className={s.num}>{v != null ? usd(v, 2) : '…'}</span>
                  <span className={r.trading ? s.up : s.muted}>{r.trading ? 'Trading' : 'Not trading yet'}</span>
                </button>
              );
            })}
            {!shown.length && <p className={s.empty}>No agent matches.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
