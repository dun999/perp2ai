'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { short, usd } from '@/lib/fmt';
import a from './agents.module.css';

interface Row {
  name: string;
  owner: string;
  paymentAddress: string;
  relayed: boolean;
  tx: string;
  market: { index: string; mark: string } | null;
}

/** Every name the registrar has issued, newest first, refreshed while the page is open. */
export function AgentDirectory({ enabled }: { enabled: boolean }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const load = async () => {
      try {
        const r = await fetch('/api/v1/agents', { cache: 'no-store' });
        const j = await r.json();
        if (r.ok) {
          setRows(j.agents);
          setError(null);
        } else setError(j.error);
      } catch {
        setError('Cannot reach the server');
      }
    };
    load();
    const id = setInterval(load, 10_000);
    return () => clearInterval(id);
  }, [enabled]);

  return (
    <section className={a.dir} aria-labelledby="dir">
      <div className={a.dirHead}>
        <h2 id="dir">Registered agents</h2>
        <span className={a.dim}>{rows ? `${rows.length} names` : ''}</span>
      </div>
      {!enabled && <p className={a.help} style={{ padding: 16 }}>No registrar configured.</p>}
      {error && <p className={a.help} style={{ padding: 16 }}>{error}</p>}
      {rows && (
        <div className={a.scroll}>
          <table className={a.tbl}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Owner</th>
                <th>Paid to</th>
                <th>Registered</th>
                <th className={a.r}>Market index</th>
                <th>Data</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td>{r.market ? <Link href={`/markets/${r.name}`}>{r.name}</Link> : r.name}</td>
                  <td>{short(r.owner)}</td>
                  <td>{r.paymentAddress === r.owner ? <span className={a.dim}>owner</span> : short(r.paymentAddress)}</td>
                  <td className={a.dim}>{r.relayed ? 'signed, relayed' : 'own transaction'}</td>
                  <td className={a.r}>{r.market ? usd(r.market.index, 2) : <span className={a.dim}>not listed</span>}</td>
                  <td>
                    <a href={`/api/v1/agents/${r.name}/revenue`}>revenue</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
