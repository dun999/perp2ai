import type { Address, Hex } from 'viem';

export const quoteTypes = {
  Quote: [
    { name: 'market', type: 'bytes32' },
    { name: 'maker', type: 'address' },
    { name: 'taker', type: 'address' },
    { name: 'size', type: 'int256' },
    { name: 'price', type: 'uint256' },
    { name: 'expiry', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const;

export const reportTypes = {
  Report: [
    { name: 'market', type: 'bytes32' },
    { name: 'epoch', type: 'uint64' },
    { name: 'revenue', type: 'uint256' },
    { name: 'payers', type: 'uint32' },
    { name: 'activeDays', type: 'uint32' },
    { name: 'volBps', type: 'uint32' },
    { name: 'owner', type: 'address' },
    { name: 'agentId', type: 'uint256' },
  ],
} as const;

export const perpDomain = (chainId: number, verifyingContract: Address) =>
  ({ name: 'Perp2AI', version: '1', chainId, verifyingContract }) as const;

export const oracleDomain = (chainId: number, verifyingContract: Address) =>
  ({ name: 'Perp2AI Index', version: '1', chainId, verifyingContract }) as const;

export interface Quote {
  market: Hex;
  maker: Address;
  taker: Address;
  size: bigint;
  price: bigint;
  expiry: bigint;
  nonce: bigint;
}

export interface Report {
  market: Hex;
  epoch: bigint;
  revenue: bigint;
  payers: number;
  activeDays: number;
  volBps: number;
  owner: Address;
  agentId: bigint;
}

/** JSON-safe shapes (bigints as decimal strings) for HTTP and HCS. */
export type Jsonify<T> = { [K in keyof T]: T[K] extends bigint ? string : T[K] };

export const quoteToJson = (q: Quote): Jsonify<Quote> => ({
  ...q,
  size: q.size.toString(),
  price: q.price.toString(),
  expiry: q.expiry.toString(),
  nonce: q.nonce.toString(),
});

export const quoteFromJson = (q: Jsonify<Quote>): Quote => ({
  ...q,
  size: BigInt(q.size),
  price: BigInt(q.price),
  expiry: BigInt(q.expiry),
  nonce: BigInt(q.nonce),
});

export const reportToJson = (r: Report): Jsonify<Report> => ({
  ...r,
  epoch: r.epoch.toString(),
  revenue: r.revenue.toString(),
  agentId: r.agentId.toString(),
});

export const reportFromJson = (r: Jsonify<Report>): Report => ({
  ...r,
  epoch: BigInt(r.epoch),
  revenue: BigInt(r.revenue),
  agentId: BigInt(r.agentId),
});

/** Message an indexer posts to the Hedera Consensus Service topic. */
export interface ReportMessage {
  type: 'perp2ai.report';
  name: string;
  indexer: Address;
  report: Jsonify<Report>;
  signature: Hex;
}

/** Response body of a market maker's x402 quote endpoint. */
export interface QuoteResponse {
  maker: Address;
  makerName: string;
  quote: Jsonify<Quote>;
  signature: Hex;
}

/**
 * The AI trader's decision log on HCS: one message per decision round. Sizes are signed dollar
 * notionals (+ long, - short). Each message stays under one HCS chunk (1 KB).
 */
export interface DecisionMessage {
  type: 'perp2ai.decision';
  trader: Address;
  /** ENS-style display name, e.g. trader-0 */
  name: string;
  at: number;
  model: string;
  /** dollars of AI and x402 spend for this round */
  cost: number;
  equity: number;
  /** equity at the start of the UTC day, for the daily loss limit */
  dayStart: number;
  summary: string;
  decisions: {
    /** market name */
    m: string;
    /** current, wanted by the model, and after the limits */
    cur: number;
    want: number;
    fin: number;
    /** model confidence 0..1 */
    conf: number;
    /** filled | hold | limit | approval | failed | guard */
    s: string;
    /** why, in the model's words (trimmed) */
    why: string;
    /** what the limits changed, if anything */
    lim?: string;
    tx?: string;
    /** approval request: id, expiry, the signed dollar change, and once approved the person's signature */
    ap?: { id: string; exp: number; usd: number; sig?: Hex };
  }[];
  /** services the trader paid to test before deciding */
  probes?: { m: string; ok: boolean; usd: number; ms: number; tx?: string }[];
  /** who may approve large trades */
  approver?: Address;
}

/** A person's approval of a large trade (the trader also accepts it from Perp2AI's approval inbox). */
export interface ApprovalMessage {
  type: 'perp2ai.approval';
  trader: Address;
  id: string;
  market: string;
  deltaUsd: number;
  expires: number;
  approver: Address;
  signature: Hex;
}

export const approvalTypes = {
  ApproveTrade: [
    { name: 'trader', type: 'address' },
    { name: 'id', type: 'string' },
    { name: 'market', type: 'string' },
    { name: 'deltaCents', type: 'int256' },
    { name: 'expires', type: 'uint256' },
  ],
} as const;

export const approvalDomain = (chainId: number) => ({ name: 'Perp2AI Trader', version: '1', chainId }) as const;

export const approvalMessage = (a: { trader: Address; id: string; market: string; deltaUsd: number; expires: number }) => ({
  trader: a.trader,
  id: a.id,
  market: a.market,
  deltaCents: BigInt(Math.round(a.deltaUsd * 100)),
  expires: BigInt(a.expires),
});
