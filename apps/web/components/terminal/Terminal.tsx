'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppNav } from '../AppNav';
import { RevenueChart } from '../RevenueChart';
import { DepositButton, TradePanel, WalletBox } from '../TradePanel';
import { useWallet } from '../Wallet';
import { pct, usd, usdCompact } from '@/lib/fmt';
import type { DetailPayload, MakerDTO, MarketDTO, MarketsPayload, PaymentsDTO, RevenueDTO } from '@/lib/types';
import { AgentPicker, type PickerRow } from './AgentPicker';
import { AgentPanel, FundingPanel, PaymentsPanel, PositionsPanel, TradesPanel, TraderPanel, type AgentProfile, type DecisionRow } from './Panels';
import { RevenueBars } from './RevenueBars';
import { useAccount, type Funding } from './trading';
import s from './term.module.css';

interface AgentRow {
  name: string;
  owner: string;
  service: string | null;
  relayed: boolean;
}

/** Polls a JSON endpoint. `data` belongs to the current url only, so a switch never shows another agent's numbers. */
function usePoll<T>(url: string | null, ms: number, seed?: { url: string; data: T } | null) {
  const [state, setState] = useState<{ url: string; data: T } | null>(seed ?? null);
  const [error, setError] = useState<{ url: string; msg: string } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    let pending = false;
    const controller = new AbortController();
    const load = async () => {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const r = await fetch(url, { cache: 'no-store', signal: controller.signal });
        const body = await r.json();
        if (!live) return;
        if (r.ok) {
          setState({ url, data: body as T });
          setError(null);
        } else setError({ url, msg: body.error ?? r.statusText });
      } catch {
        if (live) setError({ url, msg: 'Cannot reach the server' });
      } finally {
        pending = false;
      }
    };
    load();
    const id = setInterval(load, ms);
    document.addEventListener('visibilitychange', load);
    return () => {
      live = false;
      controller.abort();
      document.removeEventListener('visibilitychange', load);
      clearInterval(id);
    };
  }, [url, ms]);
  const data = state?.url === url ? state.data : null;
  return { data, error: data === null && error?.url === url ? error.msg : null };
}

const byIndex = (a: MarketDTO, b: MarketDTO) => Number(BigInt(b.index) - BigInt(a.index));
const label = (name: string) => name.split('.')[0];

/** One number in the market header; `tip` explains it in plain words on hover. */
function Stat({ name, tip, tone, children }: { name: string; tip?: string; tone?: 'up' | 'down'; children: React.ReactNode }) {
  return (
    <div className={s.stat}>
      <span className={tip ? s.tip : undefined} data-tip={tip}>
        {name}
      </span>
      <b className={tone ? s[tone] : undefined}>{children}</b>
    </div>
  );
}

/** Time until the next hourly funding payment. Ticks on its own so the page doesn't re-render every second. */
function Countdown() {
  // starts empty so the server and the browser render the same thing
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  if (now === null) return <>–</>;
  const left = 3600 - (now % 3600);
  return <>{`${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`}</>;
}

type Tab = 'positions' | 'trades' | 'funding' | 'payments' | 'trader' | 'agent';

interface TerminalProps {
  initial: MarketsPayload | null;
  initialDetail: DetailPayload | null;
  initialName?: string;
}

export function Terminal({ initial, initialDetail, initialName }: TerminalProps) {
  const url = '/api/markets';
  const list = usePoll<MarketsPayload>(url, 5000, initial && { url, data: initial });
  if (!list.data) {
    return <div className={s.term}><AppNav current="trade" /><p className={s.note}>Loading markets…</p></div>;
  }
  return <MarketTerminal data={list.data} initialDetail={initialDetail} initialName={initialName} />;
}

function MarketTerminal({ data, initialDetail, initialName }: Omit<TerminalProps, 'initial'> & { data: MarketsPayload }) {
  const markets = useMemo(() => [...data.markets].sort(byIndex), [data.markets]);
  const demo = data.demo;

  const [selected, setSelected] = useState(initialDetail?.market.name ?? initialName ?? markets[0]?.name ?? '');
  // your positions first, as on any exchange; the agent's payments and details are one click away
  const [tab, setTab] = useState<Tab>('positions');
  const [interval, setIntervalKind] = useState<'hour' | 'day'>('hour');

  const listed = useMemo(() => new Set(markets.map((x) => x.name)), [markets]);
  // an agent without a market yet shows its revenue and what it still needs before trading opens
  const isMarket = !!selected && (listed.has(selected) || initialDetail?.market.name === selected);
  const agentView = !demo && !!selected && !isMarket;

  const detail = usePoll<DetailPayload>(
    isMarket ? `/api/markets/${encodeURIComponent(selected)}` : null,
    5000,
    initialDetail ? { url: `/api/markets/${encodeURIComponent(initialDetail.market.name)}`, data: initialDetail } : null,
  );
  const agents = usePoll<{ agents: AgentRow[] }>(demo ? null : '/api/v1/agents', 30_000);
  const makerList = usePoll<{ makers: MakerDTO[] }>(demo ? null : '/api/v1/makers', 60_000);
  const week = usePoll<RevenueDTO>(agentView ? `/api/v1/agents/${selected}/revenue?interval=hour&days=1` : null, 5000);
  const chartRev = usePoll<RevenueDTO>(agentView ? `/api/v1/agents/${selected}/revenue?interval=${interval}&days=${interval === 'hour' ? 2 : 14}` : null, 5000);
  const profile = usePoll<AgentProfile>(!demo && selected ? `/api/v1/agents/${selected}` : null, 5000);
  const shownTab: Tab = !isMarket && (tab === 'trades' || tab === 'funding' || tab === 'trader') ? 'positions' : tab;
  const w = useWallet();
  const { acct, reload } = useAccount(demo ? null : w.address);
  const openCount = acct?.markets.filter((p) => p.side !== 'flat').length ?? 0;
  const decisions = usePoll<{ rounds: DecisionRow[] }>(isMarket && !demo && shownTab === 'trader' ? `/api/v1/markets/${selected}/decisions` : null, 15_000);
  const funding = usePoll<Funding>(isMarket && !demo && shownTab === 'funding' ? `/api/v1/markets/${selected}/funding` : null, 30_000);
  const pay = usePoll<PaymentsDTO>(!demo && selected && shownTab === 'payments' ? `/api/v1/agents/${selected}/payments?days=7&limit=80` : null, 5000);

  const m = isMarket ? (markets.find((x) => x.name === selected) ?? detail.data?.market ?? null) : null;
  const d = isMarket ? detail.data : null;

  // every agent in one list: trading markets first, then named agents that sell a service (market makers are left out)
  // only agents that sell a service (an x402 endpoint on the name) have revenue to trade
  const waiting = (agents.data?.agents ?? []).filter((a) => !listed.has(a.name) && !!a.service);
  const rowsKey = markets.map((x) => `${x.name}:${x.index}`).join() + '|' + (makerList.data ? waiting.map((a) => a.name).join() : '');
  const rows: PickerRow[] = useMemo(
    () => {
      const [live, rest] = rowsKey.split('|');
      const out: PickerRow[] = live ? live.split(',').map((x) => ({ name: x.split(':')[0], trading: true, revenue: x.split(':')[1] })) : [];
      if (rest) for (const n of rest.split(',')) out.push({ name: n, trading: false, revenue: null });
      return out;
    },
    [rowsKey],
  );

  // with nothing trading yet, open on the first agent (after the maker list loads, so a maker is never picked)
  const first = markets[0]?.name ?? (makerList.data ? waiting[0]?.name : undefined);
  useEffect(() => {
    if (!selected && !demo && first) setSelected(first);
  }, [selected, demo, first]);

  const select = useCallback((name: string) => {
    setSelected(name);
    if (window.location.pathname !== `/markets/${name}`) window.history.pushState(null, '', `/markets/${name}`);
    document.title = `${name} · Perp2AI`;
  }, []);

  useEffect(() => {
    const onPop = () => {
      const hit = window.location.pathname.match(/^\/markets\/(.+)$/);
      if (hit) setSelected(decodeURIComponent(hit[1]));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // the chart fills its panel
  const chartBox = useRef<HTMLDivElement>(null);
  const [chartH, setChartH] = useState(0);
  useEffect(() => {
    const el = chartBox.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setChartH(el.clientHeight - 8));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const prog = profile.data?.listing?.progress;
  const walletAgeHint = prog && prog.payerAgeDays > 0
    ? ` A new wallet counts once it is ${prog.payerAgeDays} day${prog.payerAgeDays === 1 ? '' : 's'} old.`
    : '';
  const positionsTab: [Tab, string] = ['positions', openCount ? `Positions (${openCount})` : 'Positions'];
  const tabs: [Tab, string][] = isMarket
    ? [positionsTab, ['trades', 'Trades'], ['funding', 'Funding'], ['payments', 'Payments'], ['trader', 'AI trader'], ['agent', 'Agent']]
    : [positionsTab, ['payments', 'Payments'], ['agent', 'Agent']];

  return (
    <div className={s.term}>
      <AppNav
        current="trade"
        action={!demo && markets.length > 0 ? <DepositButton acct={acct} reload={reload} /> : undefined}
      />

      <section className={s.marketBar} aria-label="Selected agent">
        <AgentPicker current={selected} rows={rows} onPick={select} />
        {profile.data?.erc8004?.verified && (
          <span className={`${s.badge} ${s.tip}`} data-tip={`ERC-8004 agent #${profile.data.erc8004.agentId}. Its ENS name and on-chain identity point to each other.`}>
            Verified agent
          </span>
        )}
        {profile.data?.records.description && <span className={s.about}>{profile.data.records.description}</span>}
        {m ? (
          <>
            <Stat name="Revenue, 24h" tip="What this agent earned from outside customers over the last 24 hours. The market follows this number.">
              {usd(m.index, 2)}
            </Stat>
            <Stat name="Mark price" tip="The price traders are paying now. Above the revenue means traders expect the agent to earn more.">
              {usd(m.mark, 2)}
              <small className={m.premium >= 0 ? s.up : s.down}>{pct(m.premium, 2)}</small>
            </Stat>
            <Stat name="Funding, 1 hour" tip="Paid every hour between longs and shorts to pull the price toward revenue. Positive: longs pay shorts." tone={m.fundingRate >= 0 ? 'up' : 'down'}>
              {pct(m.fundingRate, 3)}
            </Stat>
            <Stat name="Next funding">
              <Countdown />
            </Stat>
            <Stat name="Open interest" tip="Value of all open positions, and the most each side can hold.">
              {usdCompact(m.oiNotional)}
              <small className={s.muted}>of {usdCompact(m.oiCap)}</small>
            </Stat>
            <Stat name="Max leverage">{m.maxLeverage.toFixed(1)}×</Stat>
            <Stat name="Customers, 24h" tip="Distinct outside wallets that paid this agent in the last 24 hours. Wallets funded by the owner are left out.">
              {m.payers}
            </Stat>
          </>
        ) : agentView ? (
          <>
            <span className={s.tag}>Not trading yet</span>
            <Stat name="Revenue, 24h" tip="Everything customers paid this agent in the last 24 hours, read from public payment records.">
              {week.data ? usd(week.data.totals.trailing, 2) : '…'}
            </Stat>
            <Stat name="Payments, 24h">{week.data ? week.data.totals.payments.toLocaleString('en-US') : '…'}</Stat>
            <Stat name="Customers, 24h" tip="Distinct wallets that paid this agent in the last 24 hours.">
              {week.data ? week.data.totals.payers : '…'}
            </Stat>
          </>
        ) : null}
      </section>

      <div className={s.body}>
        <section className={s.chartPanel} aria-label="Chart">
          <div className={s.panelHead}>
            {agentView ? (
              <>
                <span className={s.title}>Revenue per {interval}</span>
                <div className={s.toggle} role="group" aria-label="Chart period">
                  <button aria-pressed={interval === 'hour'} onClick={() => setIntervalKind('hour')}>
                    Hourly
                  </button>
                  <button aria-pressed={interval === 'day'} onClick={() => setIntervalKind('day')}>
                    Daily
                  </button>
                </div>
              </>
            ) : (
              <span className={s.legend}>
                <span>
                  <i />
                  Revenue, 24h
                </span>
                <span>
                  <i className={s.mk} />
                  Mark price
                </span>
              </span>
            )}
          </div>
          <div ref={chartBox} className={s.chartBox}>
            {agentView ? (
              chartRev.data ? (
                <div className={s.chartBars}>
                  <RevenueBars rev={chartRev.data} />
                </div>
              ) : (
                <p className={s.note}>{chartRev.error ?? 'Loading…'}</p>
              )
            ) : d ? (
              chartH > 0 && <RevenueChart index={d.index} mark={d.mark} trades={d.trades} height={chartH} />
            ) : (
              <p className={s.note}>{detail.error ?? (selected || demo ? 'Loading…' : 'No agents yet.')}</p>
            )}
          </div>
        </section>

        <section className={s.bottomPanel} aria-label="Activity">
          <div className={s.tabs} role="tablist">
            {tabs.map(([k, name]) => (
              <button key={k} role="tab" aria-selected={shownTab === k} onClick={() => setTab(k)}>
                {name}
              </button>
            ))}
          </div>
          <div className={s.tabBody} role="tabpanel">
            {shownTab === 'positions' && <PositionsPanel acct={acct} connected={!!w.address} onPick={select} reload={reload} />}
            {shownTab === 'funding' && <FundingPanel f={funding.data} error={funding.error} />}
            {shownTab === 'trades' && (d ? <TradesPanel trades={d.trades} now={d.now} makers={d.makers} chainId={data.chainId} /> : <p className={s.note}>Loading…</p>)}
            {shownTab === 'payments' && <PaymentsPanel p={pay.data} error={pay.error} demo={demo} now={data.now} chainId={data.chainId} />}
            {shownTab === 'trader' && <TraderPanel rows={decisions.data?.rounds ?? null} error={decisions.error} now={data.now} chainId={data.chainId} reload={reload} />}
            {shownTab === 'agent' && <AgentPanel d={d} p={profile.data} />}
          </div>
        </section>

        <aside className={s.ticket} aria-label="Trade">
          {m && <TradePanel key={m.name} market={m} demo={demo} acct={acct} reload={reload} />}
          {agentView && (
            <div className={s.opens}>
              <h2>Trading opens soon</h2>
              <p>
                You will be able to go long or short on {label(selected)}&apos;s revenue once it has enough real customers. It lists automatically.
              </p>
              <div className={s.meter}>
                <div>
                  <span className={s.tip} data-tip={`Wallets that paid this agent in the last 24 hours. The owner's own wallets are left out.${walletAgeHint}`}>
                    Verified customers
                  </span>
                  <span className={s.num}>{prog ? `${Math.min(prog.payers, prog.minPayers)} / ${prog.minPayers}` : '…'}</span>
                </div>
                <i>
                  <b style={{ width: `${prog ? Math.min(100, (prog.payers / prog.minPayers) * 100) : 0}%` }} />
                </i>
                {week.data && prog && week.data.totals.payers > prog.payers && (
                  <small className={s.muted}>
                    {week.data.totals.payers} paid so far.{walletAgeHint}
                  </small>
                )}
              </div>
              {prog && prog.minDays > 0 && (
                <div className={s.meter}>
                  <div>
                    <span>Days of revenue</span>
                    <span className={s.num}>{Math.min(prog.days, prog.minDays)} / {prog.minDays}</span>
                  </div>
                  <i>
                    <b style={{ width: `${Math.min(100, (prog.days / prog.minDays) * 100)}%` }} />
                  </i>
                </div>
              )}
              <div className={s.meter}>
                <div>
                  <span className={s.tip} data-tip="The agent's ENS name and its ERC-8004 identity on Hedera point to each other, so nobody can list a market under someone else's agent.">
                    Verified identity
                  </span>
                  <span className={profile.data?.erc8004?.verified ? s.up : s.muted}>{profile.data ? (profile.data.erc8004?.verified ? 'Yes' : 'Waiting') : '…'}</span>
                </div>
              </div>
              <div className={s.meter}>
                <div>
                  <span className={s.tip} data-tip="Independent indexers read the agent's payments and publish its revenue on Hedera within a minute of each payment.">
                    Revenue confirmed by indexers
                  </span>
                  <span className={prog?.reported ? s.up : s.muted}>{prog ? (prog.reported ? 'Yes' : 'Waiting') : '…'}</span>
                </div>
              </div>
              <WalletBox acct={acct} reload={reload} />
            </div>
          )}
          {demo && !m && <p className={s.note}>No market selected.</p>}
        </aside>
      </div>
    </div>
  );
}
