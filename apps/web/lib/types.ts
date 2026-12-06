import type { Address, Hex } from 'viem';

/** Market as the UI sees it. USDC amounts are base-unit strings, OI is in WAD strings. */
export interface MarketDTO {
  id: Hex;
  name: string;
  listed: boolean;
  sponsored: boolean;
  index: string;
  mark: string;
  premium: number;
  fundingRate: number;
  longOI: string;
  oiNotional: string;
  /** the most each side can hold, USDC notional */
  oiCap: string;
  oiUsed: number;
  maxLeverage: number;
  insurance: string;
  payers: number;
  updatedAt: number;
  agentOwner: Address;
  agentId?: string;
}

export interface MarketsPayload {
  demo: boolean;
  chainId: number;
  now: number;
  markets: MarketDTO[];
  stats: { markets: number; indexRevenue: string; openInterest: string };
}

export interface SeriesPoint {
  t: number;
  v: string;
}

export interface TradeDTO {
  t: number;
  price: string;
  size: string;
  mark: string;
  taker: Address;
  maker: Address;
  tx: Hex;
}

export interface MakerDTO {
  address: Address;
  name: string;
  endpoint: string | null;
  verified: boolean;
}

export interface DetailPayload {
  demo: boolean;
  chainId: number;
  now: number;
  market: MarketDTO;
  index: SeriesPoint[];
  mark: SeriesPoint[];
  trades: TradeDTO[];
  makers: MakerDTO[];
  records: { addr: string | null; owner: string | null; service: string | null; hedge: string | null; index: string | null; mark: string | null };
}

export interface AccountDTO {
  collateral: string;
  size: string;
  entry: string;
  equity: string;
  initialMargin: string;
  maintenanceMargin: string;
  liquidatable: boolean;
  walletUsdc: string;
  allowance: string;
}

export interface QuoteDTO {
  maker: MakerDTO;
  quote: { market: Hex; maker: Address; taker: Address; size: string; price: string; expiry: string; nonce: string };
  signature: Hex;
  fee: string;
  /** EVM transaction hash or Hedera transaction id */
  feeTx?: string;
}

export interface PublicConfig {
  chainId: number;
  rpcUrl: string;
  local: boolean;
  perp: Address | null;
  usdc: Address | null;
  oracle: Address | null;
  /** test USDC (and gas) on request: always on the local stack, on testnet when a faucet key is set */
  faucet: boolean;
}

/** /api/v1/agents/{name}/revenue */
export interface RevenueDTO {
  name: string;
  paymentAddress: string;
  source: string;
  interval: 'hour' | 'day';
  from: number;
  to: number;
  totals: { revenue: string; payments: number; payers: number; trailing: string; windowHours: number };
  index: { revenue: string; payers: number; updatedAt: number } | null;
  series: { t: number; revenue: string; payments: number; payers: number }[];
}

/** /api/v1/agents/{name}/payments */
export interface PaymentsDTO {
  name: string;
  count: number;
  payments: { t: number; from: string; amount: string; id: string }[];
}

/** /api/v1/markets/{name}/history */
export interface HistoryDTO {
  index: { t: number; revenue: string; payers: number }[];
  funding: { t: number; premium: string }[];
}
