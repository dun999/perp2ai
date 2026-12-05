'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ago, pct, short, units, usd } from '@/lib/fmt';
import type { DetailPayload, MakerDTO, MarketDTO, PaymentsDTO, RevenueDTO, TradeDTO } from '@/lib/types';
import { RevenueBars } from './RevenueBars';
import s from './term.module.css';

export function Copy({ text, label = 'copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className={s.copy}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        } catch {}
      }}
    >
      {done ? 'copied' : label}
    </button>
  );
}

const Msg = ({ children }: { children: React.ReactNode }) => <p className={s.note}>{children}</p>;

export function RevenuePanel({
  rev,
  market,
  error,
  demo,
  interval,
  setInterval,
}: {
  rev: RevenueDTO | null;
  /** the live market row, so the index matches the ticker */
  market: MarketDTO | null;
  error: string | null;
  demo: boolean;
  interval: 'day' | 'hour';
  setInterval(v: 'day' | 'hour'): void;
}) {
  if (demo) return <Msg>Income history is read from public payment records. Start the local stack with pnpm dev to see it.</Msg>;
  if (error) return <Msg>{error}</Msg>;
  if (!rev) return <Msg>Reading payments…</Msg>;
  const days = interval === 'hour' ? 3 : 14;
  const ix = market ? { revenue: market.index, payers: market.payers } : rev.index;
  return (
    <div className={s.rev}>
      <dl className={s.revStats}>
        <div>
          <dt>Index, settles the market</dt>
          <dd>
            {ix ? usd(ix.revenue, 2) : 'n/a'}
            <small>{ix ? `7 days, ${ix.payers} outside payers, 10% cap each` : 'no indexer report yet'}</small>
          </dd>
        </div>
        <div>
          <dt>Gross, last 7 days</dt>
          <dd>{usd(rev.totals.trailing7d, 2)}</dd>
        </div>
        <div>
          <dt>Gross, last {days} days</dt>
          <dd>{usd(rev.totals.revenue, 2)}</dd>
        </div>
        <div>
          <dt>Payments</dt>
          <dd>{rev.totals.payments.toLocaleString('en-US')}</dd>
        </div>
        <div>
          <dt>Unique payers</dt>
          <dd>{rev.totals.payers}</dd>
        </div>
        <div>
          <dt>Paid to</dt>
          <dd style={{ fontSize: 12 }}>{short(rev.paymentAddress)}</dd>
        </div>
      </dl>
      <div className={s.revChart}>
        <div className={s.revTools}>
          <span>
            USDC received per {interval}
            <i />
            index window
            <i className={s.old} />
            earlier
          </span>
          <span className={s.toggle} role="group" aria-label="Bucket size">
            <button aria-pressed={interval === 'day'} onClick={() => setInterval('day')}>
              Day
            </button>
            <button aria-pressed={interval === 'hour'} onClick={() => setInterval('hour')}>
              Hour
            </button>
          </span>
        </div>
        <RevenueBars rev={rev} />
      </div>
    </div>
  );
}

export function TradesPanel({ trades, now, index, makers }: { trades: TradeDTO[]; now: number; index: string; makers: MakerDTO[] }) {
  if (!trades.length) return <Msg>No trades yet. Quotes come from market-maker agents; the first fill shows here.</Msg>;
  const makerName = new Map(makers.map((m) => [m.address.toLowerCase(), m.name.split('.')[0]]));
  const ix = Number(index);
  return (
    <table className={s.tbl}>
      <thead>
        <tr>
          <th>Time</th>
          <th>Side</th>
          <th className={s.r}>Size</th>
          <th className={s.r}>Price</th>
          <th className={s.r}>vs index</th>
          <th>Taker</th>
          <th>Maker</th>
          <th>Tx</th>
        </tr>
      </thead>
      <tbody>
        {[...trades].reverse().slice(0, 200).map((t) => {
          const buy = BigInt(t.size) > 0n;
          return (
            <tr key={t.tx + t.t}>
              <td className={s.dim}>{ago(t.t, now)}</td>
              <td className={buy ? s.up : s.down}>{buy ? 'buy' : 'sell'}</td>
              <td className={s.r}>{units(t.size.replace('-', ''))}</td>
              <td className={s.r}>{usd(t.price, 2)}</td>
              <td className={s.r}>{pct((Number(t.price) - ix) / ix, 1)}</td>
              <td>{short(t.taker)}</td>
              <td>{makerName.get(t.maker.toLowerCase()) ?? short(t.maker)}</td>
              <td className={s.dim}>{t.tx.slice(0, 10)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function PaymentsPanel({ p, error, demo, now }: { p: PaymentsDTO | null; error: string | null; demo: boolean; now: number }) {
  if (demo) return <Msg>Payments are read from public USDC transfers. Start the local stack with pnpm dev to see them.</Msg>;
  if (error) return <Msg>{error}</Msg>;
  if (!p) return <Msg>Reading payments…</Msg>;
  if (!p.payments.length) return <Msg>No payments in the last 7 days.</Msg>;
  return (
    <>
      <table className={s.tbl}>
        <thead>
          <tr>
            <th>Time</th>
            <th>Payer</th>
            <th className={s.r}>Amount</th>
            <th>Payment id</th>
          </tr>
        </thead>
        <tbody>
          {p.payments.map((x) => (
            <tr key={x.id}>
              <td className={s.dim}>{ago(x.t, now)}</td>
              <td>{short(x.from)}</td>
              <td className={s.r}>{usd(x.amount, 2)}</td>
              <td className={s.dim}>{short(x.id)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Msg>
        {p.count.toLocaleString('en-US')} payments in 7 days, newest {p.payments.length} shown. These are gross: the index leaves out wallets funded by the agent&apos;s owner and
        caps every payer at 10%.
      </Msg>
    </>
  );
}

export function MakersPanel({ makers }: { makers: MakerDTO[] }) {
  if (!makers.length) return <Msg>No market makers registered.</Msg>;
  return (
    <>
      <table className={s.tbl}>
        <thead>
          <tr>
            <th>Maker</th>
            <th>ENS check</th>
            <th>Signer</th>
            <th>Quote endpoint, perp2ai.quote</th>
          </tr>
        </thead>
        <tbody>
          {makers.map((m) => (
            <tr key={m.address}>
              <td>{m.name}</td>
              <td className={m.verified ? s.up : s.down}>{m.verified ? 'addr matches' : 'mismatch'}</td>
              <td>{short(m.address)}</td>
              <td className={s.dim}>{m.endpoint ?? 'none'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Msg>Makers are agents too. Each sells signed quotes over x402; a quote only settles if its signer is the address in the maker&apos;s ENS name.</Msg>
    </>
  );
}

export function EnsPanel({ d }: { d: DetailPayload }) {
  const rows: [string, string | null][] = [
    ['name', d.market.name],
    ['node', d.market.id],
    ['owner', d.records.owner],
    ['addr, paid here', d.records.addr],
    ['perp2ai.service', d.records.service],
    ['perp2ai.hedge', d.records.hedge],
    ['perp2ai.index', d.records.index ? `${d.records.index}  (${usd(d.records.index, 2)})` : null],
    ['perp2ai.mark', d.records.mark ? `${d.records.mark}  (${usd(d.records.mark, 2)})` : null],
  ];
  return (
    <>
      <dl className={s.kvList}>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={v ? undefined : s.dim}>{v ?? 'not set'}</dd>
          </div>
        ))}
      </dl>
      <Msg>
        The agent owns this name and its records. For a sponsored listing, the owner lets Perp2AI&apos;s relayer write the index and mark, so any ENS client can read them.{' '}
        <Link href="/agents">Get a name for your agent</Link>.
      </Msg>
    </>
  );
}

export interface AgentProfile {
  name: string;
  node: string;
  owner: string | null;
  paymentAddress: string | null;
  records: Record<string, string>;
  listing: { eligible: boolean; checks: { label: string; ok: boolean; detail: string }[] } | null;
}

/** ENS records of a named agent that has no market yet. */
export function ProfilePanel({ p }: { p: AgentProfile }) {
  const rows: [string, string | null][] = [['name', p.name], ['node', p.node], ['owner', p.owner], ['addr, paid here', p.paymentAddress], ...Object.entries(p.records)];
  return (
    <>
      <dl className={s.kvList}>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={v ? undefined : s.dim}>{v ?? 'not set'}</dd>
          </div>
        ))}
      </dl>
      <Msg>
        Every payment to the addr record counts toward this agent&apos;s revenue index. <Link href="/agents">Get a name for your agent</Link>.
      </Msg>
    </>
  );
}

export function ApiPanel({ name, origin }: { name: string; origin: string }) {
  const cmds: [string, string][] = [
    ['Income history, daily buckets', `/api/v1/agents/${name}/revenue?interval=day&days=14`],
    ['Every payment, newest first', `/api/v1/agents/${name}/payments?days=7&limit=50`],
    ['Market: index, mark, funding, open interest', `/api/v1/markets/${name}`],
    ['Index reports, hourly funding and trades', `/api/v1/markets/${name}/history`],
    ['ENS records and listing checks', `/api/v1/agents/${name}`],
    ['Market makers and their quote endpoints', `/api/v1/makers`],
  ];
  return (
    <>
      {cmds.map(([label, path]) => (
        <div className={s.cmd} key={path}>
          <span>{label}</span>
          <code>
            curl -s <b>{origin}</b>
            {path}
          </code>
          <Copy text={`curl -s '${origin}${path}'`} />
        </div>
      ))}
      <Msg>
        No key, open CORS, amounts as decimal strings. Full spec at <a href="/api/v1/openapi.json">/api/v1/openapi.json</a>, a plain guide for language models at{' '}
        <a href="/llms.txt">/llms.txt</a>.
      </Msg>
    </>
  );
}
