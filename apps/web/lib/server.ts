import { createPublicClient, http, type Address, type Hex, type PublicClient } from 'viem';
import {
  DEFAULT_AGENT_PARENT,
  EnsNames,
  LocalNames,
  AgentNamesV2,
  RegistrarNames,
  RECORDS,
  WAD,
  chainFor,
  discoverMakers,
  indexHistory,
  mockUsdcAbi,
  nodeOf,
  perpMarketAbi,
  tradeHistory,
  withAgentNames,
  type NameService,
} from '@perp2ai/core';
import { loadDeployment, loadEnsDeployment } from '@perp2ai/core/deploy';
import { demoDetail, demoMarkets } from './demo';
import { ApiError } from './api';
import type { AccountDTO, DetailPayload, MarketDTO, MarketsPayload, PublicConfig } from './types';

export const CHAIN_ID = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? 31337);
export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL ?? (CHAIN_ID === 31337 ? 'http://127.0.0.1:8545' : 'https://testnet.hashio.io/api');
export const IS_LOCAL = CHAIN_ID === 31337;
export const MIRROR_URL = process.env.HEDERA_MIRROR_URL ?? 'https://testnet.mirrornode.hedera.com';

let cached: PublicClient | null = null;
export function pub(): PublicClient {
  if (!cached) {
    cached = createPublicClient({
      chain: chainFor(CHAIN_ID, RPC_URL),
      pollingInterval: CHAIN_ID === 31337 ? 200 : 1500,
      transport: http(RPC_URL, { retryCount: 0, timeout: 4000 }),
    }) as PublicClient;
  }
  return cached;
}

export const deployment = () => loadDeployment(CHAIN_ID);

export function publicConfig(): PublicConfig {
  const d = deployment();
  return { chainId: CHAIN_ID, rpcUrl: RPC_URL, local: IS_LOCAL, perp: d?.perp ?? null, usdc: d?.usdc ?? null, oracle: d?.oracle ?? null, faucet: IS_LOCAL || !!process.env.FAUCET_KEY };
}

let ensPub: PublicClient | null = null;
/** The client for the ENS chain (Sepolia or mainnet), shared by name lookups and the agent registrar. */
export function ensClient(chainId: number, rpcUrl: string): PublicClient {
  ensPub ??= createPublicClient({ chain: chainFor(chainId, rpcUrl), transport: http(rpcUrl) }) as PublicClient;
  return ensPub;
}

/** ENS reads; agent names under the registrar's parent are read from the registrar directly. */
export function names(): NameService | null {
  const d = deployment();
  if (IS_LOCAL) {
    if (!d) return null;
    const base = new LocalNames(pub(), d.names);
    return d.registrar ? withAgentNames(base, new RegistrarNames(pub(), d.registrar, 'local'), d.agentParent ?? DEFAULT_AGENT_PARENT) : base;
  }
  const ensRpc = process.env.ENS_RPC_URL;
  if (!ensRpc) return null;
  const ensChain = Number(process.env.ENS_CHAIN_ID ?? 11155111);
  const client = ensClient(ensChain, ensRpc);
  const base = new EnsNames(client);
  const e = loadEnsDeployment(ensChain);
  if (!e) return base;
  return withAgentNames(base, e.subnames ? new AgentNamesV2(client, e.registrar) : new RegistrarNames(client, e.registrar, 'ens'), e.agentParent);
}

type RawMarket = Awaited<ReturnType<typeof readMarkets>>[number];
async function readMarkets(perp: Address) {
  return pub().readContract({ address: perp, abi: perpMarketAbi, functionName: 'getMarkets' });
}

function toDTO(m: RawMarket): MarketDTO {
  const index = m.index;
  const premium = index > 0n ? Number(m.mark - index) / Number(index) : 0;
  return {
    id: m.id,
    name: m.name,
    listed: m.listed,
    sponsored: m.sponsored,
    index: index.toString(),
    mark: m.mark.toString(),
    premium,
    fundingRate: Number(m.fundingRateWad) / 1e18,
    longOI: m.longOI.toString(),
    oiNotional: ((m.longOI * index) / WAD).toString(),
    oiCap: m.oiCapNotional.toString(),
    oiUsed: m.oiCapNotional > 0n ? Number((m.longOI * index) / WAD) / Number(m.oiCapNotional) : 0,
    maxLeverage: Number(m.maxLeverageBps) / 10_000,
    insurance: m.insurance.toString(),
    payers: m.payers,
    updatedAt: Number(m.indexUpdatedAt),
    agentOwner: m.agentOwner,
    agentId: m.agentId.toString(),
  };
}

let lastLiveMarkets: MarketsPayload | null = null;

// Only the terminal can start with an older snapshot. Agent API reads require a fresh result.
export function getInitialMarkets(): Promise<MarketsPayload | null> {
  return getMarkets().catch(() => lastLiveMarkets);
}

export async function getMarkets(): Promise<MarketsPayload> {
  const d = deployment();
  if (!d) {
    if (IS_LOCAL) return demoMarkets(CHAIN_ID);
    throw new ApiError(503, 'Market deployment unavailable');
  }
  try {
    const [raw, block] = await Promise.all([readMarkets(d.perp), pub().getBlock()]);
    const markets = raw.filter((m) => m.listed).map(toDTO).sort((a, b) => Number(BigInt(b.index) - BigInt(a.index)));
    if (!markets.length && IS_LOCAL) return { ...demoMarkets(CHAIN_ID), demo: true };
    const snapshot = {
      demo: false,
      chainId: CHAIN_ID,
      now: Number(block.timestamp),
      markets,
      stats: {
        markets: markets.length,
        indexRevenue: markets.reduce((s, m) => s + BigInt(m.index), 0n).toString(),
        openInterest: markets.reduce((s, m) => s + BigInt(m.oiNotional), 0n).toString(),
      },
    };
    if (!lastLiveMarkets || snapshot.now >= lastLiveMarkets.now) lastLiveMarkets = snapshot;
    return snapshot;
  } catch (error) {
    console.warn('Market refresh failed', { chainId: CHAIN_ID, error: error instanceof Error ? error.name : 'UnknownError' });
    throw new ApiError(503, 'Live market data temporarily unavailable');
  }
}

export async function getDetail(name: string): Promise<DetailPayload | null> {
  const d = deployment();
  if (!d) {
    if (IS_LOCAL) return demoDetail(name, CHAIN_ID);
    throw new ApiError(503, 'Market deployment unavailable');
  }
  try {
    const id = nodeOf(name);
    const p = pub();
    const raw = await p.readContract({ address: d.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [id] });
    // live: a name without a market has no detail (sample data is for runs with no deployment)
    if (!raw.listed) return null;
    const from = BigInt(d.startBlock);
    const ns = names();
    const [idx, trades, block, makers, records] = await Promise.all([
      indexHistory(p, d.oracle, id, from),
      tradeHistory(p, d.perp, id, from),
      p.getBlock(),
      ns ? discoverMakers(p, d.perp, ns) : Promise.resolve([]),
      ns ? readRecords(ns, name) : Promise.resolve({ addr: null, owner: null, service: null, hedge: null, index: null, mark: null }),
    ]);
    // mark history: each trade's EMA mark, carried forward to each index update
    const mark: { t: number; v: string }[] = [];
    let last = idx.length ? idx[0].revenue : raw.mark;
    let ti = 0;
    for (const pt of idx) {
      while (ti < trades.length && trades[ti].t <= pt.t) last = trades[ti++].mark;
      mark.push({ t: pt.t, v: last.toString() });
    }
    return {
      demo: false,
      chainId: CHAIN_ID,
      now: Number(block.timestamp),
      market: toDTO(raw),
      index: idx.map((x) => ({ t: x.t, v: x.revenue.toString() })),
      mark,
      trades: trades.slice(-40).map((t) => ({ t: t.t, price: t.price.toString(), size: t.size.toString(), mark: t.mark.toString(), taker: t.taker, maker: t.maker, tx: t.tx })),
      makers,
      records,
    };
  } catch (err) {
    console.error(`market ${name}: ${err instanceof Error ? err.message : err}`);
    throw new Error('cannot read the market from the chain right now');
  }
}

async function readRecords(ns: NameService, name: string) {
  const safe = <T,>(p: Promise<T>) => p.catch(() => null);
  const [addr, owner, service, hedge, index, mark] = await Promise.all([
    safe(ns.addr(name)),
    safe(ns.owner(name)),
    safe(ns.text(name, RECORDS.service)),
    safe(ns.text(name, RECORDS.hedge)),
    safe(ns.text(name, RECORDS.index)),
    safe(ns.text(name, RECORDS.mark)),
  ]);
  return { addr, owner, service, hedge, index, mark };
}

export async function getAccount(market: Hex, who: Address): Promise<AccountDTO | null> {
  const d = deployment();
  if (!d) return null;
  const p = pub();
  const blockNumber = await p.getBlockNumber({ cacheTime: 0 });
  const contract = { address: d.perp, abi: perpMarketAbi, blockNumber } as const;
  const [a, margin, bal, allowance] = await Promise.all([
    p.readContract({ ...contract, functionName: 'getAccount', args: [market, who] }),
    p.readContract({ ...contract, functionName: 'getMarginAccount', args: [who] }),
    p.readContract({ address: d.usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [who], blockNumber }),
    p.readContract({ address: d.usdc, abi: mockUsdcAbi, functionName: 'allowance', args: [who, d.perp], blockNumber }),
  ]);
  return {
    collateral: margin.collateral.toString(),
    size: a.size.toString(),
    entry: a.entry.toString(),
    equity: margin.equity.toString(),
    initialMargin: margin.initialMargin.toString(),
    maintenanceMargin: margin.maintenanceMargin.toString(),
    liquidatable: a.liquidatable,
    walletUsdc: bal.toString(),
    allowance: allowance.toString(),
  };
}
