/**
 * Server-side reads behind the agent API: income history from public payment records, market
 * history from contract events, agent profiles from ENS, and permissionless name registration.
 */
import { createPublicClient, createWalletClient, getAddress, http, isAddress, isHex, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  DAY,
  DEFAULT_AGENT_PARENT,
  EvmRevenue,
  HOUR,
  MAX_AGENT_TEXTS,
  MirrorRevenue,
  RECORDS,
  ROLES,
  agentName,
  agentRegistrarAbi,
  chainFor,
  discoverMakers,
  fundingHistory,
  indexHistory,
  indexOracleAbi,
  localKey,
  nodeOf,
  perpMarketAbi,
  registeredAgents,
  registrationTypedData, updateTextsTypedData, ensIdentityKey, identityHint,
  submitRegistration,
  tradeHistory,
  validLabel,
  type AgentText,
  type RevenueSource,
  INDEX_WINDOW,
  INDEX_WINDOW_HOURS,
} from '@perp2ai/core';
import { loadEnsDeployment } from '@perp2ai/core/deploy';
import { agentIdFromTx, identityProfile } from './identity';
import { ApiError } from './api';
import { CHAIN_ID, IS_LOCAL, RPC_URL, deployment, getMarkets, names, pub } from './server';

// ------------------------------------------------------------------------------------------ setup

async function chainNow(): Promise<number> {
  if (!IS_LOCAL) return Math.floor(Date.now() / 1000);
  // the local stack fast-forwards chain time, so "now" is the latest block
  return Number((await pub().getBlock()).timestamp);
}

function need<T>(v: T | null | undefined, what: string): T {
  if (v === null || v === undefined) throw new ApiError(503, `${what} is not configured on this server`);
  return v;
}

let revenueCache: { key: string; src: RevenueSource; kind: string } | null = null;
function revenueSource() {
  const d = need(deployment(), 'a market deployment');
  const key = IS_LOCAL ? `evm:${d.usdc}:${d.startBlock}` : `mirror:${process.env.USDC_TOKEN_ID}`;
  if (revenueCache?.key !== key) {
    revenueCache = IS_LOCAL
      ? { key, src: new EvmRevenue(pub(), d.usdc, BigInt(d.startBlock)), kind: 'usdc-transfer-logs' }
      : {
          key,
          src: new MirrorRevenue(process.env.HEDERA_MIRROR_URL ?? 'https://testnet.mirrornode.hedera.com', need(process.env.USDC_TOKEN_ID, 'USDC_TOKEN_ID')),
          kind: 'hedera-mirror-node',
        };
  }
  return revenueCache;
}

async function paymentAddress(name: string): Promise<Address> {
  const ns = need(names(), 'ENS');
  const addr = await ns.addr(name).catch(() => null);
  if (!addr) throw new ApiError(404, `${name} has no address record, so it has no payment history`);
  return addr;
}

export interface NamesConfig {
  chainId: number;
  client: PublicClient;
  registrar: Address;
  parent: string;
  startBlock: bigint;
  relayerKey: Hex | null;
  rpcUrl: string;
}

let ensClient: PublicClient | null = null;
/** Where agent names live: the local ENS stand-in, or the registrar on Sepolia / mainnet ENS. */
export function namesConfig(): NamesConfig | null {
  if (IS_LOCAL) {
    const d = deployment();
    if (!d?.registrar) return null;
    return { chainId: CHAIN_ID, client: pub(), registrar: d.registrar, parent: d.agentParent ?? DEFAULT_AGENT_PARENT, startBlock: BigInt(d.startBlock), relayerKey: localKey(ROLES.ensRelayer), rpcUrl: RPC_URL };
  }
  const chainId = Number(process.env.ENS_CHAIN_ID ?? 11155111);
  const rpcUrl = process.env.ENS_RPC_URL;
  const e = loadEnsDeployment(chainId);
  if (!e || !rpcUrl) return null;
  ensClient ??= createPublicClient({ chain: chainFor(chainId, rpcUrl), transport: http(rpcUrl) }) as PublicClient;
  return { chainId, client: ensClient, registrar: e.registrar, parent: e.agentParent, startBlock: BigInt(e.startBlock), relayerKey: (process.env.ENS_RELAYER_KEY as Hex | undefined) ?? null, rpcUrl };
}

// ---------------------------------------------------------------------------------------- revenue

export async function agentRevenue(name: string, days: number, interval: 'hour' | 'day') {
  const addr = await paymentAddress(name);
  const { src, kind } = revenueSource();
  const now = await chainNow();
  const step = interval === 'hour' ? HOUR : DAY;
  const from = Math.floor((now - days * DAY) / step) * step;
  const payments = await src.payments(addr, from, now);

  const buckets = new Map<number, { revenue: bigint; payments: number; payers: Set<string> }>();
  for (let t = from; t <= now; t += step) buckets.set(t, { revenue: 0n, payments: 0, payers: new Set() });
  const allPayers = new Set<string>();
  let total = 0n;
  let trailing = 0n;
  for (const p of payments) {
    const b = buckets.get(Math.floor(p.timestamp / step) * step);
    if (b) {
      b.revenue += p.amount;
      b.payments++;
      b.payers.add(p.from);
    }
    allPayers.add(p.from);
    total += p.amount;
    if (p.timestamp >= now - INDEX_WINDOW) trailing += p.amount;
  }

  const index = await currentIndex(name);
  return {
    name,
    paymentAddress: addr,
    source: kind,
    chainId: CHAIN_ID,
    asset: 'USDC',
    decimals: 6,
    interval,
    from,
    to: now,
    totals: {
      revenue: total,
      payments: payments.length,
      payers: allPayers.size,
      trailing,
      windowHours: INDEX_WINDOW_HOURS,
    },
    // What the market settles on: trailing revenue over INDEX_WINDOW after dropping owner-funded payers,
    // payers without independent history, and capping every payer at 10%.
    index,
    series: [...buckets].map(([t, b]) => ({ t, revenue: b.revenue, payments: b.payments, payers: b.payers.size })),
  };
}

export async function agentPayments(name: string, limit: number, days: number) {
  const addr = await paymentAddress(name);
  const { src, kind } = revenueSource();
  const now = await chainNow();
  const payments = await src.payments(addr, now - days * DAY, now);
  return {
    name,
    paymentAddress: addr,
    source: kind,
    count: payments.length,
    payments: payments
      .slice(-limit)
      .reverse()
      .map((p) => ({ t: p.timestamp, from: p.from, amount: p.amount, id: p.id })),
  };
}

async function currentIndex(name: string) {
  const d = deployment();
  if (!d) return null;
  const ix = await pub().readContract({ address: d.oracle, abi: indexOracleAbi, functionName: 'getIndex', args: [nodeOf(name)] });
  if (ix.updatedAt === 0n) return null;
  return { revenue: ix.revenue, payers: ix.payers, activeDays: ix.activeDays, epoch: ix.epoch, updatedAt: Number(ix.updatedAt), attestedOwner: ix.owner };
}

// ----------------------------------------------------------------------------------------- market

export async function marketHistory(name: string, fromSec: number) {
  const d = need(deployment(), 'a market deployment');
  const id = nodeOf(name);
  const p = pub();
  const m = await p.readContract({ address: d.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [id] });
  if (!m.listed) throw new ApiError(404, `${name} is not listed`);
  const start = BigInt(d.startBlock);
  const [idx, funding, trades] = await Promise.all([indexHistory(p, d.oracle, id, start), fundingHistory(p, d.perp, id, start), tradeHistory(p, d.perp, id, start)]);
  const keep = <T extends { t: number }>(xs: T[]) => xs.filter((x) => x.t >= fromSec);
  return {
    name,
    market: id,
    chainId: CHAIN_ID,
    units: { price: 'USDC (6 decimals) of 24-hour revenue', size: 'WAD (1e18) units of one day of revenue', premium: 'USDC per unit, + means longs paid shorts' },
    index: keep(idx).map((x) => ({ t: x.t, revenue: x.revenue, payers: x.payers })),
    funding: keep(funding).map((f) => ({ t: f.t, premium: f.premium })),
    trades: keep(trades).map((t) => ({ t: t.t, side: t.size > 0n ? 'buy' : 'sell', size: t.size < 0n ? -t.size : t.size, price: t.price, mark: t.mark, taker: t.taker, maker: t.maker, tx: t.tx })),
  };
}

export async function makers() {
  const d = need(deployment(), 'a market deployment');
  const ns = need(names(), 'ENS');
  const list = await discoverMakers(pub(), d.perp, ns);
  return { makers: list, howToTrade: 'Pay a maker its x402 fee at its perp2ai.quote endpoint for a signed quote, then call PerpMarket.trade(quote, signature).' };
}

// ---------------------------------------------------------------------------------------- agents

const PROFILE_TEXTS = ['description', 'url', 'avatar', RECORDS.service, RECORDS.quote, RECORDS.hedge, RECORDS.index, RECORDS.mark] as const;

export async function eligibility(name: string) {
  const d = need(deployment(), 'a market deployment');
  const ns = need(names(), 'ENS');
  const p = pub();
  const id = nodeOf(name);
  const [addr, ix, params, block] = await Promise.all([
    ns.addr(name).catch(() => null),
    p.readContract({ address: d.oracle, abi: indexOracleAbi, functionName: 'getIndex', args: [id] }),
    p.readContract({ address: d.perp, abi: perpMarketAbi, functionName: 'params' }),
    p.getBlock(),
  ]);
  const minPayers = Number(params[10]);
  const minDays = Number(params[11]);
  const maxAge = Number(params[12]);
  const age = Number(block.timestamp) - Number(ix.updatedAt);
  const checks = [
    { label: 'Identity confirmed by indexers', ok: ix.agentId > 0n, detail: ix.agentId ? `#${ix.agentId}` : 'waiting' },
    { label: 'Payment address on the name', ok: !!addr, detail: addr ? 'set' : 'not set' },
    { label: 'Revenue confirmed by indexers', ok: ix.revenue > 0n && age <= maxAge, detail: ix.revenue > 0n ? `$${(Number(ix.revenue) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })} in the last ${INDEX_WINDOW_HOURS} hours` : 'waiting' },
    { label: `${minPayers} outside customers`, ok: ix.payers >= minPayers, detail: `${ix.payers} so far` },
    ...(minDays > 0 ? [{ label: `${minDays} day${minDays === 1 ? '' : 's'} of payments`, ok: ix.activeDays >= minDays, detail: `${ix.activeDays} so far` }] : []),
  ];
  return {
    eligible: checks.every((c) => c.ok),
    checks,
    attestedOwner: ix.owner,
    // the same checks as numbers, for progress bars
    progress: { payers: ix.payers, minPayers, days: ix.activeDays, minDays, payerAgeDays: Number(process.env.MIN_PAYER_AGE_DAYS ?? 14), reported: ix.revenue > 0n && age <= maxAge },
  };
}

export async function agentProfile(name: string) {
  const ns = need(names(), 'ENS');
  const safe = <T,>(p: Promise<T>) => p.catch(() => null);
  const [owner, addr, ...texts] = await Promise.all([safe(ns.owner(name)), safe(ns.addr(name)), ...PROFILE_TEXTS.map((k) => safe(ns.text(name, k)))]);
  if (!owner && !addr) throw new ApiError(404, `${name} is not registered`);
  const records: Record<string, string> = {};
  PROFILE_TEXTS.forEach((k, i) => {
    if (texts[i]) records[k] = texts[i]!;
  });
  const markets = await getMarkets();
  const market = markets.demo ? null : (markets.markets.find((m) => m.name === name) ?? null);
  const listing = await eligibility(name).catch(() => null);
  return {
    name,
    node: nodeOf(name),
    owner,
    paymentAddress: addr,
    erc8004: await identityProfile(name),
    records,
    market,
    listing,
    links: {
      revenue: `/api/v1/agents/${name}/revenue`,
      payments: `/api/v1/agents/${name}/payments`,
      ...(market ? { market: `/api/v1/markets/${name}`, history: `/api/v1/markets/${name}/history` } : {}),
    },
  };
}

export async function listAgents() {
  const cfg = need(namesConfig(), 'the agent registrar');
  const [regs, markets] = await Promise.all([registeredAgents(cfg.client, cfg.registrar, cfg.startBlock), getMarkets()]);
  const listed = new Map(markets.demo ? [] : markets.markets.map((m) => [m.name, m]));
  const ns = names();
  // the x402 endpoint a customer pays; names without one (makers, trading bots) sell nothing
  const services = await Promise.all(regs.map((r) => ns?.text(agentName(r.label, cfg.parent), RECORDS.service).catch(() => null) ?? null));
  const service = new Map(regs.map((r, i) => [r.label, services[i] || null]));
  return {
    parent: cfg.parent,
    registrar: cfg.registrar,
    chainId: cfg.chainId,
    agents: regs.reverse().map((r) => {
      const name = agentName(r.label, cfg.parent);
      const m = listed.get(name);
      return { name, owner: r.owner, paymentAddress: r.addr, service: service.get(r.label) ?? null, relayed: getAddress(r.submitter) !== getAddress(r.owner), tx: r.tx, market: m ? { index: m.index, mark: m.mark } : null };
    }),
  };
}

// ----------------------------------------------------------------------------------------- names

/** The contract's custom error name from a viem error, if any. */
function revertName(e: unknown): string | null {
  let cur = e as { cause?: unknown; data?: { errorName?: string } } | undefined;
  for (let i = 0; cur && i < 8; i++) {
    if (cur.data?.errorName) return cur.data.errorName;
    cur = cur.cause as typeof cur;
  }
  return null;
}

function cleanTexts(raw: unknown): AgentText[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_AGENT_TEXTS) throw new ApiError(400, `texts must be an array of at most ${MAX_AGENT_TEXTS} {key, value}`);
  return raw.map((t) => {
    const key = (t as AgentText)?.key;
    const value = (t as AgentText)?.value;
    if (typeof key !== 'string' || typeof value !== 'string' || !key || key.length > 256 || value.length > 512) {
      throw new ApiError(400, 'each text needs a key (1-256 chars) and a value (up to 512 chars)');
    }
    return { key, value };
  });
}

function cleanAddress(v: unknown, field: string): Address {
  if (typeof v !== 'string' || !isAddress(v)) throw new ApiError(400, `${field} must be an address`);
  return getAddress(v);
}

function cleanLabel(v: unknown): string {
  const label = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!validLabel(label)) throw new ApiError(400, 'label must be 3-63 characters of a-z, 0-9 and hyphens, with no hyphen at either end');
  return label;
}

export async function nameStatus(rawLabel: string) {
  const cfg = need(namesConfig(), 'the agent registrar');
  const label = rawLabel.trim().toLowerCase();
  const name = agentName(label, cfg.parent);
  const valid = validLabel(label);
  const available = valid ? await cfg.client.readContract({ address: cfg.registrar, abi: agentRegistrarAbi, functionName: 'available', args: [label] }) : false;
  return { label, name, node: valid ? nodeOf(name) : null, valid, available, registrar: cfg.registrar, chainId: cfg.chainId };
}

/** Returns the EIP-712 request the agent signs. Posting the signature to /api/v1/names registers it. */
export async function prepareRegistration(body: Record<string, unknown>) {
  const cfg = need(namesConfig(), 'the agent registrar');
  const label = cleanLabel(body.label);
  const owner = cleanAddress(body.owner, 'owner');
  const addr = body.addr === undefined ? owner : cleanAddress(body.addr, 'addr');
  const texts = cleanTexts(body.texts);
  const [available, nonce, block] = await Promise.all([
    cfg.client.readContract({ address: cfg.registrar, abi: agentRegistrarAbi, functionName: 'available', args: [label] }),
    cfg.client.readContract({ address: cfg.registrar, abi: agentRegistrarAbi, functionName: 'nonces', args: [owner] }),
    cfg.client.getBlock(),
  ]);
  if (!available) throw new ApiError(409, `${agentName(label, cfg.parent)} is taken`);
  const td = registrationTypedData(cfg.chainId, cfg.registrar, { label, owner, addr, texts, nonce, deadline: block.timestamp + 3600n });
  // nonce and deadline as plain numbers so the payload goes straight into eth_signTypedData_v4 or viem
  const typedData = {
    ...td,
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      ...td.types,
    },
    message: { ...td.message, nonce: Number(nonce), deadline: Number(td.message.deadline) },
  };
  return {
    name: agentName(label, cfg.parent),
    typedData,
    next: 'Sign typedData with the owner key (eth_signTypedData_v4), then POST {label, owner, addr, texts, deadline, signature} to /api/v1/names.',
  };
}

/** Submits a signed registration with the server's relayer. The signer owns the name; the relayer pays gas. */
export async function relayRegistration(body: Record<string, unknown>) {
  const cfg = need(namesConfig(), 'the agent registrar');
  const relayerKey = need(cfg.relayerKey, 'ENS_RELAYER_KEY');
  const label = cleanLabel(body.label);
  const owner = cleanAddress(body.owner, 'owner');
  const addr = cleanAddress(body.addr, 'addr');
  const texts = cleanTexts(body.texts);
  if (typeof body.signature !== 'string' || !isHex(body.signature)) throw new ApiError(400, 'signature must be 0x hex');
  if (typeof body.deadline !== 'string' && typeof body.deadline !== 'number') throw new ApiError(400, 'deadline is required');
  const deadline = BigInt(body.deadline);

  const relayer = createWalletClient({ account: privateKeyToAccount(relayerKey), chain: chainFor(cfg.chainId, cfg.rpcUrl), transport: http(cfg.rpcUrl) });
  let tx: Hex;
  try {
    tx = await submitRegistration(relayer, cfg.client, cfg.registrar, { label, owner, addr, texts, deadline }, body.signature as Hex);
  } catch (e) {
    const reasons: Record<string, string> = {
      Unavailable: 'name is taken',
      BadSignature: 'signature does not match this request and nonce',
      Expired: 'request expired, prepare a new one',
      InvalidLabel: 'invalid label',
      TooManyRecords: `at most ${MAX_AGENT_TEXTS} text records`,
    };
    const name = revertName(e);
    throw new ApiError(400, (name && reasons[name]) ?? (e as { shortMessage?: string }).shortMessage ?? 'registration reverted');
  }
  const name = agentName(label, cfg.parent);
  return { name, node: nodeOf(name), owner, paymentAddress: addr, tx, chainId: cfg.chainId };
}

/** Owner-signed edits to existing names. agentId is a shorthand for both identity discovery records. */
export async function updateRecords(body: Record<string, unknown>, relay: boolean) {
  const cfg = need(namesConfig(), 'the agent registrar');
  const label = cleanLabel(body.label);
  const owner = cleanAddress(body.owner, 'owner');
  const node = nodeOf(agentName(label, cfg.parent));
  const contract = { address: cfg.registrar, abi: agentRegistrarAbi } as const;
  let texts = cleanTexts(body.texts);
  // agents usually know their registration transaction, not the minted ID: read it from the receipt
  if (body.registrationTx !== undefined) {
    if (typeof body.registrationTx !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(body.registrationTx)) throw new ApiError(400, 'registrationTx must be a transaction hash');
    body = { ...body, agentId: (await agentIdFromTx(body.registrationTx as Hex, owner, agentName(label, cfg.parent))).toString() };
  }
  if (body.agentId !== undefined) {
    if (texts.length || typeof body.agentId !== 'string' || !/^[1-9]\d{0,77}$/.test(body.agentId) || BigInt(body.agentId) >= 2n ** 256n) {
      throw new ApiError(400, 'supply a positive decimal uint256 agentId or texts');
    }
    const registry = need(deployment()?.identityRegistry, 'identity registry');
    texts = [{ key: ensIdentityKey(CHAIN_ID, registry, BigInt(body.agentId)), value: '1' }, { key: identityHint, value: body.agentId }];
  }
  if (!texts.length) throw new ApiError(400, 'texts or agentId required');
  const current = await cfg.client.readContract({ ...contract, functionName: 'ownerOf', args: [node] });
  if (getAddress(current) !== owner) throw new ApiError(403, 'only the current name owner may sign');
  if (!relay) {
    const [nonce, block] = await Promise.all([cfg.client.readContract({ ...contract, functionName: 'nonces', args: [owner] }), cfg.client.getBlock()]);
    const typedData = updateTextsTypedData(cfg.chainId, cfg.registrar, { node, owner, texts, nonce, deadline: block.timestamp + 3600n });
    return { typedData, next: 'Sign typedData and POST label, owner, texts, deadline and signature to /api/v1/names/records.' };
  }
  if (typeof body.signature !== 'string' || !isHex(body.signature) || !/^\d{1,20}$/.test(String(body.deadline))) throw new ApiError(400, 'signature and deadline required');
  const key = need(cfg.relayerKey, 'ENS_RELAYER_KEY');
  const wallet = createWalletClient({ account: privateKeyToAccount(key), chain: chainFor(cfg.chainId, cfg.rpcUrl), transport: http(cfg.rpcUrl) });
  const call = { ...contract, functionName: 'setTextsFor', args: [node, owner, texts, BigInt(String(body.deadline)), body.signature] } as const;
  try {
    await cfg.client.simulateContract({ account: wallet.account, ...call });
    const tx = await wallet.writeContract(call);
    if ((await cfg.client.waitForTransactionReceipt({ hash: tx })).status !== 'success') throw new Error('record update reverted');
    return { node, tx, chainId: cfg.chainId };
  } catch (e) {
    if (revertName(e)) throw new ApiError(400, `record update rejected: ${revertName(e)}`);
    throw e;
  }
}
