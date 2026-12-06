import { DEMO_AGENTS, nodeOf } from '@perp2ai/core';
import type { DetailPayload, MarketDTO, MarketsPayload, SeriesPoint } from './types';

/**
 * Sample data shown only when no chain is reachable, so the site still renders. Every view that
 * uses it says so. Run `pnpm dev` for the live local market.
 */
const HOUR = 3600;

function series(seed: number, start: number, end: number, noise: number, hours: number, now: number): SeriesPoint[] {
  let s = seed;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  let w = 0;
  return Array.from({ length: hours }, (_, i) => {
    w = w * 0.85 + (r() - 0.5) * noise;
    const base = start + ((end - start) * i) / (hours - 1);
    return { t: now - (hours - 1 - i) * HOUR, v: String(Math.round(base * (1 + w) * 1e6)) };
  });
}

function demoSeries(i: number, now: number) {
  const a = DEMO_AGENTS[i];
  const weekly = (r: number) => a.price * r * 7;
  const idx = series(11 + i, weekly(a.rate[0] * 1.15), weekly(a.rate[1]), a.noise * 0.12, 7 * 24, now);
  const lead = (a.rate[1] - a.rate[0]) / a.rate[0] / 14;
  const mark = idx.map((p, k) => ({ t: p.t, v: String(Math.round(Number(p.v) * (1 + lead * 3 + Math.sin(k / 9) * 0.006))) }));
  return { idx, mark };
}

function market(i: number, now: number): MarketDTO {
  const a = DEMO_AGENTS[i];
  const { idx, mark } = demoSeries(i, now);
  const index = BigInt(idx[idx.length - 1].v);
  const m = BigInt(mark[mark.length - 1].v);
  const premium = Number(m - index) / Number(index);
  const oiUsed = [0.42, 0.18, 0.66, 0.08][i] ?? 0.2;
  return {
    id: nodeOf(a.name),
    name: a.name,
    listed: true,
    sponsored: a.sponsored,
    index: index.toString(),
    mark: m.toString(),
    premium,
    fundingRate: premium / 24,
    longOI: String(BigInt(Math.round(oiUsed * 1e6)) * 10n ** 12n),
    oiNotional: String((index * BigInt(Math.round(oiUsed * 1e6))) / 1_000_000n),
    oiCap: index.toString(),
    oiUsed,
    maxLeverage: [4.2, 1.6, 2.8, 6.1][i] ?? 2,
    insurance: String(Math.round(Number(index) * 0.004)),
    payers: [21, 26, 33, 38][i] ?? 20,
    updatedAt: now,
    agentOwner: '0x0000000000000000000000000000000000000000',
  };
}

export function demoMarkets(chainId: number): MarketsPayload {
  const now = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
  const markets = DEMO_AGENTS.map((_, i) => market(i, now));
  return {
    demo: true,
    chainId,
    now,
    markets,
    stats: {
      markets: markets.length,
      indexRevenue: markets.reduce((s, m) => s + BigInt(m.index), 0n).toString(),
      openInterest: markets.reduce((s, m) => s + BigInt(m.oiNotional), 0n).toString(),
    },
  };
}

export function demoDetail(name: string, chainId: number): DetailPayload | null {
  const i = DEMO_AGENTS.findIndex((a) => a.name === name);
  if (i < 0) return null;
  const now = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
  const { idx, mark } = demoSeries(i, now);
  return {
    demo: true,
    chainId,
    now,
    market: market(i, now),
    index: idx,
    mark,
    trades: [],
    makers: [],
    records: { addr: null, owner: null, service: null, hedge: null, index: null, mark: null },
  };
}
