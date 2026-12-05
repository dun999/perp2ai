'use client';

import { ago, short, units, usd } from '@/lib/fmt';
import type { DetailPayload, MakerDTO, PaymentsDTO, TradeDTO } from '@/lib/types';
import s from './term.module.css';

const Msg = ({ children }: { children: React.ReactNode }) => <p className={s.note}>{children}</p>;

/** HashScan on Hedera; nothing on the local chain. */
function explorer(chainId: number) {
  return chainId === 296 ? 'https://hashscan.io/testnet' : chainId === 295 ? 'https://hashscan.io/mainnet' : null;
}

function Ext({ href, children }: { href: string | null; children: React.ReactNode }) {
  if (!href) return <span className={s.dim}>{children}</span>;
  return (
    <a className={s.ext} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export interface AgentProfile {
  name: string;
  node: string;
  owner: string | null;
  paymentAddress: string | null;
  records: Record<string, string>;
  listing: {
    eligible: boolean;
    checks: { label: string; ok: boolean; detail: string }[];
    progress?: { payers: number; minPayers: number; days: number; minDays: number; reported: boolean };
  } | null;
}

export function TradesPanel({ trades, now, makers, chainId }: { trades: TradeDTO[]; now: number; makers: MakerDTO[]; chainId: number }) {
  if (!trades.length) return <Msg>No trades yet.</Msg>;
  const makerName = new Map(makers.map((m) => [m.address.toLowerCase(), m.name.split('.')[0]]));
  const base = explorer(chainId);
  return (
    <table className={s.tbl}>
      <thead>
        <tr>
          <th>Time</th>
          <th>Side</th>
          <th className={s.r}>Size</th>
          <th className={s.r}>Price</th>
          <th className={s.r}>Value</th>
          <th>Trader</th>
          <th>Market maker</th>
          <th className={s.r}>Transaction</th>
        </tr>
      </thead>
      <tbody>
        {[...trades]
          .reverse()
          .slice(0, 200)
          .map((t) => {
            const buy = BigInt(t.size) > 0n;
            const size = units(t.size.replace('-', ''));
            return (
              <tr key={t.tx + t.t}>
                <td className={s.dim}>{ago(t.t, now)}</td>
                <td className={buy ? s.up : s.down}>{buy ? 'Long' : 'Short'}</td>
                <td className={`${s.r} ${s.mono}`}>{size}</td>
                <td className={`${s.r} ${s.mono}`}>{usd(t.price, 2)}</td>
                <td className={`${s.r} ${s.mono}`}>{usd((Number(size) * Number(t.price)) / 1e6, 2)}</td>
                <td className={s.mono}>{short(t.taker)}</td>
                <td>{makerName.get(t.maker.toLowerCase()) ?? short(t.maker)}</td>
                <td className={s.r}>
                  <Ext href={base && `${base}/transaction/${t.tx}`}>View</Ext>
                </td>
              </tr>
            );
          })}
      </tbody>
    </table>
  );
}

export function PaymentsPanel({ p, error, demo, now, chainId }: { p: PaymentsDTO | null; error: string | null; demo: boolean; now: number; chainId: number }) {
  if (demo) return <Msg>Payments show here when the market runs on a live network.</Msg>;
  if (error) return <Msg>{error}</Msg>;
  if (!p) return <Msg>Loading payments…</Msg>;
  if (!p.payments.length) return <Msg>No payments in the last 7 days.</Msg>;
  const base = explorer(chainId);
  return (
    <table className={s.tbl}>
      <thead>
        <tr>
          <th>Time</th>
          <th>Customer</th>
          <th className={s.r}>Amount</th>
          <th className={s.r}>Transaction</th>
        </tr>
      </thead>
      <tbody>
        {p.payments.map((x) => (
          <tr key={x.id}>
            <td className={s.dim}>{ago(x.t, now)}</td>
            <td className={s.mono}>
              <Ext href={base && /^0\.0\.\d+$/.test(x.from) ? `${base}/account/${x.from}` : null}>{short(x.from)}</Ext>
            </td>
            <td className={`${s.r} ${s.mono}`}>{usd(x.amount, 2)}</td>
            <td className={s.r}>
              <Ext href={base && (x.id.startsWith('0x') ? `${base}/transaction/${x.id}` : `${base}/transactionsById/${x.id}`)}>View</Ext>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The agent's ENS name and what it publishes there, for a listed market or a named agent. */
export function AgentPanel({ d, p }: { d?: DetailPayload | null; p?: AgentProfile | null }) {
  const rows: [string, string | null | undefined][] = d
    ? [
        ['ENS name', d.market.name],
        ['About', p?.records.description],
        ['Owner', d.records.owner],
        ['Customers pay', d.records.addr],
        ['Service', d.records.service],
        ['Owner hedge disclosed', d.records.hedge],
        ['Sponsored by owner', d.market.sponsored ? 'Yes, the owner publishes revenue and mark price to the name' : 'No'],
      ]
    : p
      ? [
          ['ENS name', p.name],
          ['Owner', p.owner],
          ['Customers pay', p.paymentAddress],
          ['About', p.records.description],
          ['Service', p.records['perp2ai.service']],
        ]
      : [];
  if (!rows.length) return <Msg>Loading…</Msg>;
  return (
    <dl className={s.kv}>
      {rows
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  );
}
