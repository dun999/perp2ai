'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RevenueChart } from '../RevenueChart';
import { TradePanel } from '../TradePanel';
import { ago, pct, short, usd, usdCompact } from '@/lib/fmt';
import type { DetailPayload, MakerDTO, MarketDTO, MarketsPayload, PaymentsDTO, RevenueDTO } from '@/lib/types';
import { ApiPanel, Copy, EnsPanel, MakersPanel, PaymentsPanel, ProfilePanel, RevenuePanel, TradesPanel, type AgentProfile } from './Panels';
import { RevenueBars } from './RevenueBars';
import { TermBar } from './TermBar';
import s from './term.module.css';

const TABS = [
  ['revenue', 'Revenue'],
  ['trades', 'Trades'],
  ['payments', 'Payments'],
  ['makers', 'Makers'],
  ['ens', 'ENS'],
  ['api', 'API'],
] as const;
type Tab = (typeof TABS)[number][0];

interface AgentRow {
  name: string;
  owner: string;
  relayed: boolean;
}

/** Polls a JSON endpoint. `data` belongs to the current url only, so a switch never shows another market's numbers. */
function usePoll<T>(url: string | null, ms: number, seed?: { url: string; data: T } | null) {
  const [state, setState] = useState<{ url: string; data: T } | null>(seed ?? null);
  const [error, setError] = useState<{ url: string; msg: string } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    const load = async () => {
      try {
        const r = await fetch(url, { cache: 'no-store' });
        const body = await r.json();
        if (!live) return;
        if (r.ok) {
          setState({ url, data: body as T });
          setError(null);
        } else setError({ url, msg: body.error ?? r.statusText });
      } catch {
        if (live) setError({ url, msg: 'Cannot reach the server' });
      }
    };
    load();
    const id = setInterval(load, ms);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [url, ms]);
  return { data: state?.url === url ? state.data : null, error: error?.url === url ? error.msg : null };
}

const byIndex = (a: MarketDTO, b: MarketDTO) => Number(BigInt(b.index) - BigInt(a.index));
const label = (name: string) => name.split('.')[0];
const parent = (name: string) => name.slice(name.indexOf('.'));

export function Terminal({ initial, initialDetail, initialName }: { initial: MarketsPayload; initialDetail: DetailPayload | null; initialName?: string }) {
  const list = usePoll<MarketsPayload>('/api/markets', 4000, { url: '/api/markets', data: initial });
  const data = list.data ?? initial;
  const markets = useMemo(() => [...data.markets].sort(byIndex), [data.markets]);
  const demo = data.demo;

  const [selected, setSelected] = useState(initialDetail?.market.name ?? initialName ?? markets[0]?.name ?? '');
  const [tab, setTab] = useState<Tab>('revenue');
  const [interval, setIntervalKind] = useState<'day' | 'hour'>('day');
  const [query, setQuery] = useState('');
  const [origin, setOrigin] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);

  const listed = useMemo(() => new Set(markets.map((x) => x.name)), [markets]);
  // a named agent without a market shows its income and listing checks instead
  const isMarket = !!selected && (listed.has(selected) || initialDetail?.market.name === selected);
  const agentView = !demo && !!selected && !isMarket;

  const detailUrl = isMarket ? `/api/markets/${encodeURIComponent(selected)}` : null;
  const detail = usePoll<DetailPayload>(detailUrl, 5000, initialDetail ? { url: `/api/markets/${encodeURIComponent(initialDetail.market.name)}`, data: initialDetail } : null);
  const revUrl = !demo && selected ? `/api/v1/agents/${selected}/revenue?interval=${interval}&days=${interval === 'hour' ? 3 : 14}` : null;
  const rev = usePoll<RevenueDTO>(revUrl, 20_000);
  const pay = usePoll<PaymentsDTO>(!demo && selected && tab === 'payments' ? `/api/v1/agents/${selected}/payments?days=7&limit=80` : null, 8000);
  const agents = usePoll<{ agents: AgentRow[] }>(demo ? null : '/api/v1/agents', 30_000);
  const makerList = usePoll<{ makers: MakerDTO[] }>(demo ? null : '/api/v1/makers', 60_000);
  const profile = usePoll<AgentProfile>(agentView ? `/api/v1/agents/${selected}` : null, 30_000);
  const hourly = usePoll<RevenueDTO>(agentView ? `/api/v1/agents/${selected}/revenue?interval=hour&days=2` : null, 20_000);

  const m = isMarket ? (markets.find((x) => x.name === selected) ?? detail.data?.market ?? null) : null;
  const d = isMarket ? detail.data : null;
  const q = query.trim().toLowerCase();
  const shown = markets.filter((x) => x.name.includes(q));
  const makerNames = new Set((makerList.data?.makers ?? []).map((x) => x.name));
  const unlisted = (agents.data?.agents ?? []).filter((a) => !listed.has(a.name) && a.name.includes(q));
  // named agents that sell a service; makers sell quotes and never get a market of their own
  const candidates = unlisted.filter((a) => !makerNames.has(a.name));
  const nav = [...shown.map((x) => x.name), ...candidates.map((a) => a.name)];
  const checks = profile.data?.listing?.checks ?? [];

  useEffect(() => setOrigin(window.location.origin), []);

  // with nothing listed yet, open on the first named agent
  // (after the maker list loads, so a maker's name is never picked)
  const firstName = markets[0]?.name ?? (makerList.data ? candidates[0]?.name : undefined);
  useEffect(() => {
    if (!selected && !demo && firstName) setSelected(firstName);
  }, [selected, demo, firstName]);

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

  const navKey = nav.join(',');
  const move = useCallback(
    (dir: number) => {
      const list = navKey ? navKey.split(',') : [];
      if (!list.length) return;
      const i = list.indexOf(selected);
      select(list[(i + dir + list.length) % list.length]);
    },
    [navKey, selected, select],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) {
        if (e.key === 'Escape') t.blur();
        if (e.key === 'Enter' && t === filterRef.current && navKey) select(navKey.split(',')[0]);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        filterRef.current?.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        move(1);
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        move(-1);
      } else if (/^[1-6]$/.test(e.key)) setTab(TABS[Number(e.key) - 1][0]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [move, select, navKey]);

  // the chart fills its pane
  const chartBox = useRef<HTMLDivElement>(null);
  const [chartH, setChartH] = useState(0);
  useEffect(() => {
    const el = chartBox.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setChartH(el.clientHeight - 12));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const endpoint = !selected
    ? '/api/v1/markets'
    : {
        revenue: `/api/v1/agents/${selected}/revenue?interval=${interval}`,
        trades: isMarket ? `/api/v1/markets/${selected}/history` : '/api/v1/markets',
        payments: `/api/v1/agents/${selected}/payments`,
        makers: '/api/v1/makers',
        ens: `/api/v1/agents/${selected}`,
        api: '/api/v1/openapi.json',
      }[tab];

  const days = d && d.index.length > 1 ? Math.round((d.index.at(-1)!.t - d.index[0].t) / 86_400) : 7;

  return (
    <div className={s.term}>
      <TermBar current="markets" live={!demo} chainId={data.chainId}>
        <span className={s.chain}>{new Date(data.now * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC</span>
      </TermBar>

      <section className={s.ticker} aria-label="Selected market">
        {m ? (
          <>
            <div className={s.tickName}>
              <b>
                {label(m.name)}
                <small>{parent(m.name)}</small>
              </b>
              <span>
                {m.sponsored && <em className={`${s.tag} ${s.ok}`}>sponsored</em>}
                {demo && <em className={s.tag}>sample</em>}
                <span>owner {short(m.agentOwner)}</span>
              </span>
            </div>
            <dl className={s.tick}>
              <dt>Index, 7d outside revenue</dt>
              <dd>{usd(m.index, 2)}</dd>
            </dl>
            <dl className={s.tick}>
              <dt>Mark</dt>
              <dd>
                <span style={{ color: 'var(--accent)' }}>{usd(m.mark, 2)}</span>
                <small className={m.premium >= 0 ? s.up : s.down}>{pct(m.premium, 2)}</small>
              </dd>
            </dl>
            <dl className={s.tick}>
              <dt>Funding / hour</dt>
              <dd className={m.fundingRate >= 0 ? s.up : s.down}>
                {pct(m.fundingRate, 3)}
                <small className={s.dim}>{m.fundingRate >= 0 ? 'longs pay' : 'shorts pay'}</small>
              </dd>
            </dl>
            <dl className={s.tick}>
              <dt>Open interest / cap</dt>
              <dd>
                <span className={s.mini}>
                  <i style={{ width: `${Math.min(100, m.oiUsed * 100)}%` }} />
                </span>
                {usdCompact(m.oiNotional)} <span className={s.dim}>/ {usdCompact(m.index)}</span>
              </dd>
            </dl>
            <dl className={s.tick}>
              <dt>Max leverage</dt>
              <dd>{m.maxLeverage.toFixed(1)}×</dd>
            </dl>
            <dl className={s.tick}>
              <dt>Outside payers</dt>
              <dd>{m.payers}</dd>
            </dl>
            <dl className={s.tick}>
              <dt>Index updated</dt>
              <dd>{ago(m.updatedAt, data.now)}</dd>
            </dl>
          </>
        ) : agentView ? (
          <>
            <div className={s.tickName}>
              <b>
                {label(selected)}
                <small>{parent(selected)}</small>
              </b>
              <span>
                <em className={s.tag}>not listed</em>
                {profile.data?.owner && <span>owner {short(profile.data.owner)}</span>}
              </span>
            </div>
            <dl className={s.tick}>
              <dt>Gross income, 7d</dt>
              <dd>{rev.data ? usd(rev.data.totals.trailing7d, 2) : '…'}</dd>
            </dl>
            <dl className={s.tick}>
              <dt>Payments, {interval === 'hour' ? 3 : 14}d</dt>
              <dd>{rev.data ? rev.data.totals.payments.toLocaleString('en-US') : '…'}</dd>
            </dl>
            <dl className={s.tick}>
              <dt>Unique payers</dt>
              <dd>{rev.data ? rev.data.totals.payers : '…'}</dd>
            </dl>
            <dl className={s.tick}>
              <dt>Listing checks</dt>
              <dd>
                {checks.length ? `${checks.filter((c) => c.ok).length} of ${checks.length}` : '…'}
                <small className={s.dim}>{profile.data?.listing?.eligible ? 'ready to list' : 'open to anyone once all pass'}</small>
              </dd>
            </dl>
          </>
        ) : (
          <div className={s.tickName}>
            <b>No markets yet</b>
            <span>
              <Link href="/list">List the first agent</Link>
            </span>
          </div>
        )}
      </section>

      <div className={s.grid}>
        <aside className={s.watch} aria-label="Markets">
          <div className={s.paneHead}>
            <span>
              Markets <b>{markets.length}</b>
            </span>
            <span>{usdCompact(data.stats.weeklyRevenue)} / wk indexed</span>
          </div>
          <input
            ref={filterRef}
            className={s.filter}
            placeholder="Filter  /"
            aria-label="Filter markets"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
          />
          <div className={s.wl} role="listbox" aria-label="Agent markets">
            <div className={`${s.wlRow} ${s.wlHead}`} aria-hidden="true">
              <span>Agent</span>
              <span className={s.r}>Index</span>
              <span className={s.r}>Prem.</span>
            </div>
            {shown.map((x) => (
              <button key={x.id} className={s.wlRow} role="option" aria-selected={x.name === selected} onClick={() => select(x.name)}>
                <span className={s.wlName}>
                  <b>{label(x.name)}</b>
                  <small>{pct(x.fundingRate, 3)} / h</small>
                </span>
                <span className={s.r}>{usd(x.index)}</span>
                <span className={`${s.r} ${x.premium >= 0 ? s.up : s.down}`}>{pct(x.premium, 1)}</span>
              </button>
            ))}
            {!shown.length && <p className={s.empty}>{q || markets.length ? 'No market matches.' : 'Nothing listed yet. Named agents below show live income until they qualify.'}</p>}

            {!demo && (
              <div className={s.names}>
                <div className={s.sub}>
                  <span>Named, not listed {unlisted.length > 0 && <b>{unlisted.length}</b>}</span>
                  <Link href="/agents">Get a name</Link>
                </div>
                {unlisted.slice(0, 30).map((a) =>
                  makerNames.has(a.name) ? (
                    <div className={s.nameRow} key={a.name}>
                      <span>{label(a.name)}</span>
                      <span>maker</span>
                    </div>
                  ) : (
                    <button key={a.name} className={s.nameRow} role="option" aria-selected={a.name === selected} onClick={() => select(a.name)}>
                      <span>{label(a.name)}</span>
                      <span>{a.relayed ? 'gasless' : short(a.owner)}</span>
                    </button>
                  ),
                )}
                {agents.data && !unlisted.length && <p className={s.empty}>Every named agent has a market.</p>}
              </div>
            )}
          </div>
        </aside>

        <section className={s.chartPane} aria-label="Index and mark">
          <div className={s.paneHead}>
            {agentView ? (
              <span>
                Income per hour <b>48h</b>
              </span>
            ) : (
              <span>
                Index vs mark <b>{days}d</b>
              </span>
            )}
            <span className={s.legend} style={agentView ? { display: 'none' } : undefined}>
              <span>
                <i />
                index
              </span>
              <span>
                <i className={s.mk} />
                mark
              </span>
              <span>
                <i className={s.buy} />
                buy
              </span>
              <span>
                <i className={s.sell} />
                sell
              </span>
            </span>
          </div>
          <div ref={chartBox} className={s.chartBox}>
            {agentView ? (
              hourly.data ? (
                <div className={s.chartBars}>
                  <RevenueBars rev={hourly.data} />
                </div>
              ) : (
                <p className={s.note}>{hourly.error ?? 'Reading payments…'}</p>
              )
            ) : d ? (
              chartH > 0 && <RevenueChart index={d.index} mark={d.mark} trades={d.trades} height={chartH} />
            ) : (
              <p className={s.note}>{detail.error ?? (selected || demo ? 'Loading…' : 'Nothing listed yet.')}</p>
            )}
          </div>
        </section>

        <section className={s.bottom} aria-label="Market data">
          <div className={s.tabs} role="tablist">
            {TABS.map(([k, name], i) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
                {name}
                <kbd>{i + 1}</kbd>
              </button>
            ))}
          </div>
          <div className={s.tabBody} role="tabpanel">
            {tab === 'revenue' && <RevenuePanel rev={rev.data} market={m} error={rev.error} demo={demo} interval={interval} setInterval={setIntervalKind} />}
            {tab === 'trades' && d && <TradesPanel trades={d.trades} now={d.now} index={d.market.index} makers={d.makers} />}
            {tab === 'payments' && <PaymentsPanel p={pay.data} error={pay.error} demo={demo} now={data.now} />}
            {tab === 'makers' && d && <MakersPanel makers={d.makers} />}
            {tab === 'ens' && d && <EnsPanel d={d} />}
            {tab === 'api' && selected && <ApiPanel name={selected} origin={origin} />}
            {agentView && tab === 'trades' && <p className={s.note}>{label(selected)} has no market yet, so nothing has traded. Trades show here once it lists.</p>}
            {agentView && tab === 'makers' && (makerList.data ? <MakersPanel makers={makerList.data.makers} /> : <p className={s.note}>Loading…</p>)}
            {agentView && tab === 'ens' && (profile.data ? <ProfilePanel p={profile.data} /> : <p className={s.note}>{profile.error ?? 'Reading ENS…'}</p>)}
            {isMarket && !d && tab !== 'revenue' && tab !== 'payments' && tab !== 'api' && <p className={s.note}>Loading…</p>}
          </div>
        </section>

        <aside className={s.ticket} aria-label="Trade">
          <div className={`${s.paneHead} ${s.ticketHead}`}>
            <span>{agentView ? 'Listing' : 'Ticket'}</span>
            {(m || agentView) && <b>{label(m?.name ?? selected)}</b>}
          </div>
          {m && <TradePanel key={m.name} market={m} demo={demo} bare />}
          {agentView && (
            <>
              <ul className={s.checks} aria-label="Listing checks">
                {checks.map((c) => (
                  <li key={c.label} className={c.ok ? s.pass : undefined}>
                    <i aria-hidden="true" />
                    <span>
                      {c.label}
                      <small>{/^0x[0-9a-f]{40}$/i.test(c.detail) ? short(c.detail) : c.detail}</small>
                    </span>
                    <b>{c.ok ? 'pass' : 'wait'}</b>
                  </li>
                ))}
                {!checks.length && <li>{profile.error ?? 'Reading listing checks…'}</li>}
              </ul>
              <p className={s.ticketNote}>
                Trading opens once {label(selected)} is listed. When every check passes, anyone can list it with one transaction. Indexers report every half hour.
              </p>
              <Link className="btn" href={`/list?name=${encodeURIComponent(selected)}`}>
                {profile.data?.listing?.eligible ? 'List this agent' : 'Open the listing page'}
              </Link>
            </>
          )}
        </aside>
      </div>

      <footer className={s.status}>
        <code>
          <b>GET </b>
          {endpoint}
        </code>
        <Copy text={`${origin}${endpoint}`} />
        <span className={s.keys}>
          <kbd>↑↓</kbd>market<kbd>/</kbd>filter<kbd>1–6</kbd>panels
        </span>
      </footer>
    </div>
  );
}
