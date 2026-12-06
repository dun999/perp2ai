'use client';

import { useState } from 'react';
import { ago, pct, short, units, usd } from '@/lib/fmt';
import type { DetailPayload, MakerDTO, PaymentsDTO, TradeDTO } from '@/lib/types';
import { errText, useWallet } from '../Wallet';
import { post, toBase, type Account, type Funding, type Position, type Tx } from './trading';
import s from './term.module.css';

const label = (name: string) => name.split('.')[0];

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
  erc8004?: {
    agentRegistry: string;
    agentId: string;
    owner: string;
    registrationUrl: string;
    verified: boolean;
    reputation: { revenue: string | null; count: string; indexers: string[] };
  } | null;
  ensv2?: {
    resolver: string | null;
    migrated: boolean;
    paymentPreference?: { chainId: number; token?: string }[] | null;
    accounts?: { chainId: number; address: string; verified: boolean }[];
  } | null;
  pnl?: { calls: number; failed: number; revenueUsd: number; aiCostUsd: number; boughtUsd: number; profitUsd: number; since: string } | null;
  listing: {
    eligible: boolean;
    checks: { label: string; ok: boolean; detail: string }[];
    progress?: { payers: number; minPayers: number; days: number; minDays: number; payerAgeDays: number; reported: boolean };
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
  const id = p?.erc8004;
  const identity: [string, React.ReactNode][] = id
    ? [
        [
          'ERC-8004 identity',
          <>
            Agent #{id.agentId} on Hedera{id.verified ? ', linked both ways with the ENS name' : ', not yet linked from the ENS name'} ·{' '}
            <a className={s.ext} href={id.registrationUrl} target="_blank" rel="noreferrer">
              Registration file
            </a>
          </>,
        ],
        [
          'Reputation',
          id.reputation.revenue
            ? `${usd(id.reputation.revenue, 2)} revenue in 24 hours, confirmed by ${id.reputation.count} indexer report${id.reputation.count === '1' ? '' : 's'}`
            : 'No indexer reports yet',
        ],
      ]
    : p
      ? [['ERC-8004 identity', 'None yet']]
      : [];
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
  const pnl = p?.pnl;
  const v2 = p?.ensv2;
  const paid = v2?.accounts?.find((a) => a.verified);
  const extra: [string, React.ReactNode][] = [
    ...(pnl && pnl.calls
      ? ([['Earnings', `${usd(pnl.revenueUsd, 2)} from ${pnl.calls} paid calls, ${usd(pnl.aiCostUsd + pnl.boughtUsd, 2)} spent on AI and data, ${usd(pnl.profitUsd, 2)} profit`]] as [string, string][])
      : []),
    ...(p?.records['agent-endpoint[mcp]'] ? ([['MCP endpoint', p.records['agent-endpoint[mcp]']]] as [string, string][]) : []),
    ...(v2?.migrated ? ([['Paid in', `${v2.paymentPreference?.length ?? 0} dollar tokens on Hedera${paid ? `, to ${short(paid.address)}, which signed to confirm it` : ''}`]] as [string, string][]) : []),
  ];
  return (
    <dl className={s.kv}>
      {[...rows.filter(([, v]) => v), ...extra, ...identity].map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Your open positions in every market, with close and take profit / stop loss. */
export function PositionsPanel({ acct, connected, onPick, reload }: { acct: Account | null; connected: boolean; onPick: (name: string) => void; reload: () => void }) {
  const w = useWallet();
  const [busy, setBusy] = useState<string | null>(null);
  const [edit, setEdit] = useState<Position | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (!connected) return <Msg>Connect a wallet to see your positions.</Msg>;
  if (!acct) return <Msg>Loading…</Msg>;
  const open = acct.markets.filter((p) => p.side !== 'flat');
  if (!open.length) return <Msg>No open positions.</Msg>;

  const close = async (p: Position) => {
    setBusy(p.market);
    setMsg(null);
    try {
      const r = await post<{ quote: { price: string }; transaction: Tx }>('/orders/close', { market: p.market, taker: w.address });
      await w.send(r.transaction);
      setMsg({ ok: true, text: `Closed ${label(p.market)} at ${usd(r.quote.price, 2)}.` });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <table className={s.tbl}>
        <thead>
          <tr>
            <th>Market</th>
            <th>Side</th>
            <th className={s.r}>Value</th>
            <th className={s.r}>Entry</th>
            <th className={s.r}>Mark</th>
            <th className={s.r}>Profit / loss</th>
            <th className={s.r}>
              <span className={s.tip} data-tip="If the mark price reaches this, the position is closed by a keeper and margin is lost. An estimate.">
                Liquidation
              </span>
            </th>
            <th className={s.r}>
              <span className={s.tip} data-tip="The part of your account margin this position uses.">Margin</span>
            </th>
            <th className={s.r}>
              <span className={s.tip} data-tip="Funding paid (negative) or received since your last trade in this market.">
                Funding
              </span>
            </th>
            <th>Take profit / stop loss</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {open.map((p) => {
            const pnl = BigInt(p.unrealizedPnl);
            const fund = BigInt(p.fundingAccrued);
            const t = p.trigger;
            return (
              <tr key={p.market}>
                <td>
                  <button className={s.link} onClick={() => onPick(p.market)}>
                    {label(p.market)}
                  </button>
                </td>
                <td className={p.side === 'long' ? s.up : s.down}>{p.side === 'long' ? 'Long' : 'Short'}</td>
                <td className={`${s.r} ${s.mono}`}>{usd(p.notional, 2)}</td>
                <td className={`${s.r} ${s.mono}`}>{usd(p.entry, 2)}</td>
                <td className={`${s.r} ${s.mono}`}>{usd(p.mark, 2)}</td>
                <td className={`${s.r} ${s.mono} ${pnl >= 0n ? s.up : s.down}`}>
                  {pnl >= 0n ? '+' : ''}
                  {usd(p.unrealizedPnl, 2)}
                </td>
                <td className={`${s.r} ${s.mono}`}>{p.estimatedLiquidationPrice ? usd(p.estimatedLiquidationPrice, 2) : '–'}</td>
                <td className={`${s.r} ${s.mono}`}>{usd(p.initialMargin, 2)}</td>
                <td className={`${s.r} ${s.mono} ${fund > 0n ? s.up : fund < 0n ? s.down : ''}`}>{usd(p.fundingAccrued, 2)}</td>
                <td>
                  <button className={s.link} onClick={() => setEdit(p)}>
                    {t.takeProfit !== '0' || t.stopLoss !== '0' ? `${t.takeProfit !== '0' ? usd(t.takeProfit, 2) : '–'} / ${t.stopLoss !== '0' ? usd(t.stopLoss, 2) : '–'}` : 'Add'}
                  </button>
                </td>
                <td className={s.r}>
                  <button className={s.rowBtn} disabled={!!busy} onClick={() => close(p)}>
                    {busy === p.market ? 'Confirm in wallet…' : 'Close'}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {msg && <p className={`${s.note} ${msg.ok ? s.up : s.down}`}>{msg.text}</p>}
      {edit && <TpslDialog p={edit} onClose={() => setEdit(null)} onDone={reload} />}
    </>
  );
}

/** Set or remove take profit and stop loss on one position. */
function TpslDialog({ p, onClose, onDone }: { p: Position; onClose: () => void; onDone: () => void }) {
  const w = useWallet();
  const cents = (v: string) => (v === '0' ? '' : (Number(v) / 1e6).toFixed(2));
  const [tp, setTp] = useState(cents(p.trigger.takeProfit));
  const [sl, setSl] = useState(cents(p.trigger.stopLoss));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const long = p.side === 'long';

  const save = async (takeProfit: string, stopLoss: string) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await post<{ transaction: Tx }>('/tx/tpsl', { market: p.market, takeProfit: toBase(takeProfit).toString(), stopLoss: toBase(stopLoss).toString(), from: w.address });
      await w.send(r.transaction);
      onDone();
      onClose();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={s.dialogBack} onClick={onClose}>
      <div className={s.dialog} role="dialog" aria-modal="true" aria-label="Take profit and stop loss" onClick={(e) => e.stopPropagation()}>
        <h2>Take profit / stop loss</h2>
        <p className={s.note}>
          {label(p.market)}, {long ? 'long' : 'short'} from {usd(p.entry, 2)}. Mark price is {usd(p.mark, 2)}. When the mark reaches either price, your whole position is closed.
        </p>
        <label className={s.obLabel} htmlFor="tp">
          Take profit {long ? '(above the mark)' : '(below the mark)'}
        </label>
        <div className={s.obInput}>
          <input id="tp" inputMode="decimal" placeholder="None" value={tp} onChange={(e) => setTp(e.target.value.replace(/[^\d.]/g, ''))} />
          <span>$</span>
        </div>
        <label className={s.obLabel} htmlFor="sl">
          Stop loss {long ? '(below the mark)' : '(above the mark)'}
        </label>
        <div className={s.obInput}>
          <input id="sl" inputMode="decimal" placeholder="None" value={sl} onChange={(e) => setSl(e.target.value.replace(/[^\d.]/g, ''))} />
          <span>$</span>
        </div>
        {err && <p className="msg err">{err}</p>}
        <div className={s.obPair}>
          <button className="btn" disabled={busy} onClick={() => save(tp, sl)}>
            {busy ? 'Confirm in wallet…' : 'Save'}
          </button>
          <button className="btn quiet" disabled={busy} onClick={() => (p.trigger.takeProfit !== '0' || p.trigger.stopLoss !== '0' ? save('0', '0') : onClose())}>
            {p.trigger.takeProfit !== '0' || p.trigger.stopLoss !== '0' ? 'Remove both' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Hourly funding payments between longs and shorts. */
export function FundingPanel({ f, error }: { f: Funding | null; error: string | null }) {
  if (error) return <Msg>{error}</Msg>;
  if (!f) return <Msg>Loading…</Msg>;
  if (!f.history.length) return <Msg>No funding paid yet. It is settled every hour once the market trades.</Msg>;
  return (
    <table className={s.tbl}>
      <thead>
        <tr>
          <th>Hour</th>
          <th className={s.r}>Rate</th>
          <th>Who paid</th>
        </tr>
      </thead>
      <tbody>
        {[...f.history].reverse().map((h) => {
          const rate = Number(h.rateWad) / 1e18;
          return (
            <tr key={h.hour}>
              <td className={s.dim}>{new Date(Number(h.hour) * 3600 * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric' })}</td>
              <td className={`${s.r} ${s.mono} ${rate >= 0 ? s.up : s.down}`}>{pct(rate, 4)}</td>
              <td>{rate > 0 ? 'Longs paid shorts' : rate < 0 ? 'Shorts paid longs' : 'Nobody'}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export interface DecisionRow {
  seq: number;
  at: number;
  trader: string;
  traderName: string;
  model: string;
  current: number;
  wanted: number;
  final: number;
  confidence: number;
  status: string;
  reasoning: string;
  limits: string | null;
  tx: string | null;
  approval: {
    id: string;
    deltaUsd: number;
    approver: string | null;
    waiting: boolean;
    signedHere: boolean;
    typedData: {
      domain: { name: string; version: string; chainId: number };
      primaryType: 'ApproveTrade';
      message: { trader: string; id: string; market: string; deltaCents: number; expires: number };
    } | null;
  } | null;
}

const STATUS: Record<string, string> = {
  filled: 'Traded',
  hold: 'Kept its position',
  limit: 'Held back by a limit',
  approval: 'Waiting for approval',
  failed: 'Failed',
  guard: 'Protected margin',
};

const position = (v: number) => (v === 0 ? 'None' : `${v > 0 ? 'Long' : 'Short'} ${usd(Math.abs(v))}`);

/** The AI trader's decisions on this market, with its reasons; the named approver can approve large trades here. */
export function TraderPanel({ rows, error, now, chainId, reload }: { rows: DecisionRow[] | null; error: string | null; now: number; chainId: number; reload: () => void }) {
  const w = useWallet();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (error) return <Msg>{error}</Msg>;
  if (!rows) return <Msg>Loading…</Msg>;
  if (!rows.length) return <Msg>The AI trader has not decided anything on this market yet.</Msg>;
  const base = explorer(chainId);

  const approve = async (r: DecisionRow) => {
    const td = r.approval?.typedData;
    if (!td) return;
    setBusy(r.approval!.id);
    setMsg(null);
    try {
      const signature = await w.signTypedData({
        domain: td.domain,
        types: {
          ApproveTrade: [
            { name: 'trader', type: 'address' },
            { name: 'id', type: 'string' },
            { name: 'market', type: 'string' },
            { name: 'deltaCents', type: 'int256' },
            { name: 'expires', type: 'uint256' },
          ],
        },
        primaryType: 'ApproveTrade',
        message: { ...td.message, deltaCents: BigInt(td.message.deltaCents), expires: BigInt(td.message.expires) },
      } as Parameters<typeof w.signTypedData>[0]);
      await post('/approvals', { trader: r.trader, id: r.approval!.id, signature });
      setMsg({ ok: true, text: 'Approved. The trader will place it within a few minutes.' });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <table className={s.tbl}>
        <thead>
          <tr>
            <th>Time</th>
            <th>Trader</th>
            <th>Decision</th>
            <th className={s.r}>Before</th>
            <th className={s.r}>After</th>
            <th className={s.r}>Confidence</th>
            <th>Why</th>
            <th className={s.r} />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const mine = !!w.address && !!r.approval?.approver && w.address.toLowerCase() === r.approval.approver.toLowerCase();
            return (
              <tr key={`${r.seq}`}>
                <td className={s.dim}>{ago(r.at, now)}</td>
                <td>{r.traderName}</td>
                <td className={r.status === 'filled' ? s.up : r.status === 'failed' ? s.down : ''}>
                  {STATUS[r.status] ?? r.status}
                  {r.approval?.waiting ? ` (${r.approval.deltaUsd > 0 ? '+' : ''}${usd(r.approval.deltaUsd)})` : ''}
                </td>
                <td className={`${s.r} ${s.mono}`}>{position(r.current)}</td>
                <td className={`${s.r} ${s.mono}`}>{position(r.final)}</td>
                <td className={`${s.r} ${s.mono}`}>{Math.round(r.confidence * 100)}%</td>
                <td>
                  {r.reasoning}
                  {r.limits ? <span className={s.dim}> Limit: {r.limits}</span> : null}
                </td>
                <td className={s.r}>
                  {r.tx ? (
                    <Ext href={base && `${base}/transaction/${r.tx}`}>View</Ext>
                  ) : r.approval?.waiting && mine && !r.approval.signedHere ? (
                    <button className={s.rowBtn} disabled={!!busy} onClick={() => approve(r)}>
                      Approve
                    </button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {msg && <p className={`${s.note} ${msg.ok ? s.up : s.down}`}>{msg.text}</p>}
    </>
  );
}
