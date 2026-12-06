import { DAY } from './units';

/**
 * The index is an agent's outside revenue over this trailing window. Production uses 7 days; the
 * hackathon testnet uses 24 hours so markets list and move within a judging session.
 */
export const INDEX_WINDOW = DAY;
export const INDEX_WINDOW_HOURS = INDEX_WINDOW / 3600;
/** Short label for the window, as shown on stats: "24h" or "7d". */
export const INDEX_WINDOW_LABEL = INDEX_WINDOW_HOURS <= 48 ? `${INDEX_WINDOW_HOURS}h` : `${INDEX_WINDOW / DAY}d`;
/** ERC-8004 reputation tag the indexers post the index under. */
export const REVENUE_TAG = `revenue${INDEX_WINDOW_LABEL}`;

/** One incoming payment to an agent. `from` is an address or Hedera account id. */
export interface Payment {
  from: string;
  to: string;
  amount: bigint;
  timestamp: number;
  id: string;
}

/** What the indexer knows about a payer's history. */
export interface PayerProfile {
  firstSeen: number;
  fundedBy: Set<string>;
  counterparties: Set<string>;
}

export interface IndexRules {
  windowSec: number;
  /** payers must be at least this old */
  minPayerAgeSec: number;
  /** payers must have paid at least this many distinct parties (independent history) */
  minCounterparties: number;
  /** cap on any single payer's share of the index, as a fraction (spec: 10%) */
  capShare: number;
}

export const DEFAULT_RULES: IndexRules = {
  windowSec: INDEX_WINDOW,
  minPayerAgeSec: 14 * DAY,
  minCounterparties: 2,
  capShare: 0.1,
};

export interface IndexResult {
  revenue: bigint;
  payers: number;
  rawRevenue: bigint;
  dropped: { ownerFunded: string[]; noHistory: string[] };
  capped: string[];
  perPayer: Map<string, bigint>;
}

/**
 * Trailing revenue (INDEX_WINDOW) from outside payers only:
 *  1. drop payers funded by the agent's owner (or by the agent itself),
 *  2. require each payer to have independent history (age and distinct counterparties),
 *  3. cap any single payer at 10% of the resulting index.
 */
export function computeIndex(args: {
  agent: string;
  owner: string | null;
  payments: Payment[];
  profiles: Map<string, PayerProfile>;
  now: number;
  rules?: Partial<IndexRules>;
}): IndexResult {
  const rules = { ...DEFAULT_RULES, ...args.rules };
  const agent = args.agent.toLowerCase();
  const owner = args.owner?.toLowerCase() ?? null;
  const since = args.now - rules.windowSec;

  const perPayer = new Map<string, bigint>();
  let rawRevenue = 0n;
  for (const p of args.payments) {
    if (p.timestamp < since || p.timestamp > args.now) continue;
    const from = p.from.toLowerCase();
    rawRevenue += p.amount;
    perPayer.set(from, (perPayer.get(from) ?? 0n) + p.amount);
  }

  const ownerFunded: string[] = [];
  const noHistory: string[] = [];
  const eligible = new Map<string, bigint>();
  for (const [payer, amount] of perPayer) {
    const prof = args.profiles.get(payer);
    const funders = new Set([...(prof?.fundedBy ?? [])].map((f) => f.toLowerCase()));
    if (payer === owner || payer === agent || (owner && funders.has(owner)) || funders.has(agent)) {
      ownerFunded.push(payer);
      continue;
    }
    const others = new Set([...(prof?.counterparties ?? [])].map((c) => c.toLowerCase()));
    others.delete(agent);
    const oldEnough = prof ? args.now - prof.firstSeen >= rules.minPayerAgeSec : false;
    // "independent history": the payer existed well before and pays others besides this agent
    if (!oldEnough || others.size < rules.minCounterparties - 1) {
      noHistory.push(payer);
      continue;
    }
    eligible.set(payer, amount);
  }

  const { total, cap } = cappedSum([...eligible.values()], rules.capShare);
  const capped = [...eligible.entries()].filter(([, a]) => a > cap).map(([p]) => p);
  return { revenue: total, payers: eligible.size, rawRevenue, dropped: { ownerFunded, noHistory }, capped, perPayer };
}

/**
 * Solves I = sum(min(a_i, s * I)) exactly: the largest index in which no payer contributes more
 * than share s of it. With fewer than 1/s payers the only consistent index is 0, which is why
 * listings need enough distinct payers.
 */
export function cappedSum(amounts: bigint[], share: number): { total: bigint; cap: bigint } {
  const a = amounts.filter((x) => x > 0n).sort((x, y) => (y > x ? 1 : y < x ? -1 : 0));
  const n = a.length;
  const inv = Math.round(1 / share); // 10 for 10%
  const suffix: bigint[] = new Array(n + 1).fill(0n);
  for (let i = n - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + a[i];

  for (let k = 0; k <= n && k < inv; k++) {
    // top k payers capped at I/inv, the rest uncapped: I = inv * rest / (inv - k)
    const I = (BigInt(inv) * suffix[k]) / BigInt(inv - k);
    const capOk = k === 0 || a[k - 1] * BigInt(inv) >= I;
    const restOk = k === n || a[k] * BigInt(inv) <= I;
    if (capOk && restOk) return { total: I, cap: I / BigInt(inv) };
  }
  return { total: 0n, cap: 0n };
}

/** Revenue totals per `bucketSec` for the last `count` buckets, oldest first. */
export function bucketSeries(payments: Payment[], now: number, bucketSec: number, count: number, include?: (p: Payment) => boolean) {
  const out = new Array<number>(count).fill(0);
  for (const p of payments) {
    if (include && !include(p)) continue;
    const age = now - p.timestamp;
    if (age < 0 || age >= count * bucketSec) continue;
    out[count - 1 - Math.floor(age / bucketSec)] += Number(p.amount) / 1e6;
  }
  return out;
}

/** Daily revenue totals for the last `days` days, oldest first. */
export const dailySeries = (payments: Payment[], now: number, days: number, include?: (p: Payment) => boolean) =>
  bucketSeries(payments, now, DAY, days, include);

/**
 * Volatility of the index, in basis points, from revenue buckets (oldest first) that each cover
 * 1/`perWindow` of the window: their coefficient of variation / sqrt(perWindow). Buckets before the
 * first payment are ignored, so a new agent is not penalised for the time before it existed.
 */
export function indexVolatilityBps(buckets: number[], perWindow: number): number {
  const first = buckets.findIndex((x) => x > 0);
  if (first < 0) return 10_000;
  return volatilityBps(buckets.slice(first), perWindow);
}

/** Revenue volatility in basis points: per-bucket coefficient of variation / sqrt(buckets per window). */
export function volatilityBps(daily: number[], perWindow = 7): number {
  const n = daily.length;
  if (n < 2) return 10_000;
  const mean = daily.reduce((s, x) => s + x, 0) / n;
  if (mean <= 0) return 10_000;
  const variance = daily.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1);
  return Math.min(10_000, Math.round((Math.sqrt(variance) / mean / Math.sqrt(perWindow)) * 10_000));
}

/** Days since the first counted payment. */
export function activeDays(payments: Payment[], now: number): number {
  if (payments.length === 0) return 0;
  const first = payments.reduce((m, p) => Math.min(m, p.timestamp), Infinity);
  return Math.max(0, Math.floor((now - first) / DAY));
}
