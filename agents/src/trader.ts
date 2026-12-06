/**
 * Trader agents.
 *
 * STRATEGY=ai: an AI trader. Each round it reads every listed market (index, mark, funding, open
 * interest, revenue trend), each agent's public profit and loss, and a sample of the agent's work that
 * it buys over x402, then asks Qwen 4 Max for a target position per market with its reasons. Code,
 * not the model, enforces the limits: position and total size, leverage, a daily loss stop, a trade
 * step, a cooldown and a minimum confidence. Trades above APPROVAL_USD wait for a person to sign an
 * approval. That person is named on the trader's ENS name (record perp2ai.approver, else the name's
 * owner when that is not the trader itself; TRADER_APPROVER is only a fallback). The approval, which the web app posts to HCS. Every round goes to the HCS
 * topic with the model's reasons, what the limits changed and the fills, so anyone can audit it.
 * A liquidation guardian runs between rounds: it adds margin, or cuts the largest position, before
 * the account can be liquidated.
 *
 * STRATEGY=momentum | fade: formula traders, kept as counterparties and as a baseline for the AI.
 */
import { formatUnits, getAddress, isAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import {
  RECORDS,
  ROLES,
  WAD,
  approvalDomain,
  approvalMessage,
  approvalTypes,
  bestQuote,
  buyQuotes,
  discoverMakers,
  fetchWithPayment,
  fmtPct,
  fmtUsd,
  growthPerDay,
  indexHistory,
  labelOf,
  mockUsdcAbi,
  perpMarketAbi,
  readTopic,
  usdc,
  MAX_ALLOWANCE,
  type ApprovalMessage,
  type DecisionMessage,
  type MakerInfo,
} from '@perp2ai/core';
import { argInt, ctx, every, pace, payAssets, payerFor, revertReason, rng, sleep } from './lib/ctx';
import { BudgetExceeded, LARGE_MODEL, chatJson, llmConfigured } from './lib/llm';

const n = argInt('TRADER', 0);
const strategy = process.env.STRATEGY ?? (n % 2 === 0 ? 'momentum' : 'fade');
const c = ctx({ name: `trader-${n}`, keyIndex: ROLES.traders[n], keyEnv: 'TRADER_KEY' });
const me = c.wallet.account.address;
const payer = payerFor(c);
const rand = rng(100 + n);
const label = process.env.TRADER_NAME ?? `trader-${n}`;
const env = (k: string, d: number) => Number(process.env[k] ?? d);

const marketAbi = { address: c.dep.perp, abi: perpMarketAbi } as const;
type MarketView = Awaited<ReturnType<typeof readMarkets>>[number];
const readMarkets = async () => (await c.pub.readContract({ ...marketAbi, functionName: 'getMarkets' })).filter((m) => m.listed && m.index > 0n);
const dollars = (raw: bigint) => Number(formatUnits(raw, 6));
const units = (size: bigint) => Number(size) / 1e18;
/** USDC per unit (6 decimals) → dollars per unit */
const notional = (size: bigint, price: bigint) => units(size) * dollars(price);

async function deposit(amount: bigint) {
  const wallet = await c.pub.readContract({ address: c.dep.usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [me] });
  if (amount > wallet) amount = wallet;
  if (amount <= 0n) return 0n;
  const allowance = await c.pub.readContract({ address: c.dep.usdc, abi: mockUsdcAbi, functionName: 'allowance', args: [me, c.dep.perp] });
  if (allowance < amount) {
    await c.pub.waitForTransactionReceipt({ hash: await c.wallet.writeContract({ address: c.dep.usdc, abi: mockUsdcAbi, functionName: 'approve', args: [c.dep.perp, MAX_ALLOWANCE] }) });
  }
  await c.pub.waitForTransactionReceipt({ hash: await c.wallet.writeContract({ ...marketAbi, functionName: 'deposit', args: [amount] }) });
  c.log(`deposited ${fmtUsd(amount)} margin`);
  return amount;
}

/** Tops margin up to `want` once it falls below half of it. */
async function ensureCollateral(want: bigint) {
  const acct = await c.pub.readContract({ ...marketAbi, functionName: 'getMarginAccount', args: [me] });
  if (acct.collateral >= want / 2n) return acct;
  await deposit(want - BigInt(acct.collateral));
  return c.pub.readContract({ ...marketAbi, functionName: 'getMarginAccount', args: [me] });
}

let makerCache: { at: number; list: MakerInfo[] } | null = null;
async function makers() {
  if (!makerCache || Date.now() - makerCache.at > 10 * 60_000) makerCache = { at: Date.now(), list: await discoverMakers(c.pub, c.dep.perp, c.names) };
  return makerCache.list;
}

/** Buys quotes from every maker, simulates the best, then trades. Returns the tx hash or why not. */
async function execute(m: { id: Hex; name: string }, delta: bigint): Promise<{ ok: true; tx: Hex; price: bigint } | { ok: false; why: string }> {
  const { quotes, failures } = await buyQuotes({ makers: await makers(), market: m.name, size: delta, taker: me, payer, maxFee: usdc(0.05), assets: payAssets(c) });
  for (const f of failures) c.log(`${f.maker.name}: ${f.error}`);
  const best = bestQuote(quotes);
  if (!best) return { ok: false, why: failures[0]?.error ?? 'no quote' };
  try {
    await c.pub.simulateContract({ account: c.wallet.account, ...marketAbi, functionName: 'trade', args: [best.quote, best.signature] });
    const hash = await c.wallet.writeContract({ ...marketAbi, functionName: 'trade', args: [best.quote, best.signature] });
    const r = await c.pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') return { ok: false, why: 'trade reverted' };
    return { ok: true, tx: hash, price: best.quote.price };
  } catch (e) {
    return { ok: false, why: revertReason(e) };
  }
}

// ------------------------------------------------------------------------------- formula strategies

async function formulaRound() {
  const markets = await readMarkets();
  if (!markets.length) return;
  const m = markets[Math.floor(rand() * markets.length)];
  const [acct, position] = await Promise.all([
    ensureCollateral(m.index / 2n),
    c.pub.readContract({ ...marketAbi, functionName: 'getAccount', args: [m.id, me] }),
  ]);
  // view: expected revenue growth over 3 days vs the premium already in the mark
  const growth = growthPerDay(await indexHistory(c.pub, c.dep.oracle, m.id, BigInt(c.dep.startBlock))) * 3;
  const premium = Number(m.mark - m.index) / Number(m.index);
  const edge = strategy === 'momentum' ? growth - premium : premium > 0.02 ? -premium : growth;
  const conviction = Math.max(-1, Math.min(1, edge * 12));
  const lev = Number(m.maxLeverageBps) / 10_000;
  const maxUnits = Math.min(0.3, (Number(acct.available + position.initialMargin) * lev * 0.6) / Number(m.index));
  const target = BigInt(Math.round(conviction * maxUnits * 1e6)) * 10n ** 12n;
  let delta = target - position.size;
  const step = WAD / 20n;
  if (delta > step) delta = step;
  if (delta < -step) delta = -step;
  if (delta > -WAD / 200n && delta < WAD / 200n) return;
  const r = await execute(m, delta);
  if (!r.ok) return c.log(`skipped ${m.name}: ${r.why}`);
  c.log(`filled ${m.name} ${delta > 0n ? 'buy' : 'sell'} ${Math.abs(units(delta)).toFixed(3)} @ ${fmtUsd(r.price)} (growth ${fmtPct(growth)} vs premium ${fmtPct(premium)})`);
}

// -------------------------------------------------------------------------------------- AI strategy

const L = {
  maxPosition: env('MAX_POSITION_USD', 250),
  maxGross: env('MAX_GROSS_USD', 600),
  maxLeverage: env('MAX_LEVERAGE', 3),
  dailyLoss: env('DAILY_LOSS_USD', 100),
  maxStep: env('MAX_STEP_USD', 150),
  minTrade: env('MIN_TRADE_USD', 10),
  minConfidence: env('MIN_CONFIDENCE', 0.55),
  cooldownSec: env('COOLDOWN_MIN', 45) * 60,
  approvalUsd: env('APPROVAL_USD', 200),
  approvalTtlSec: env('APPROVAL_TTL_MIN', 60) * 60,
  probeMaxUsd: env('PROBE_MAX_USD', 1),
  probeEverySec: env('PROBE_EVERY_HOURS', 12) * 3600,
  margin: env('MARGIN_USD', 1000),
};
const ensName = label.includes('.') ? label : `${label}.${c.agentNames?.parent ?? 'perp2ai.eth'}`;

/**
 * Who may approve this trader's large trades, read from its ENS name so whoever runs a trader names the
 * person on the name itself: the perp2ai.approver record, else the name's owner (unless that is the
 * trader's own wallet), else TRADER_APPROVER. Re-read every 5 minutes; a change needs no restart.
 */
let approver: Address | undefined;
let approverAt = 0;
async function refreshApprover() {
  if (Date.now() - approverAt < 5 * 60_000) return;
  approverAt = Date.now();
  const person = (a?: string | null) => (a && isAddress(a) && getAddress(a) !== me ? getAddress(a) : undefined);
  const next =
    person(await c.names.text(ensName, 'perp2ai.approver').catch(() => null)) ??
    person(await c.names.owner(ensName).catch(() => null)) ??
    person(process.env.TRADER_APPROVER);
  if (next !== approver) c.log(next ? `trades over $${L.approvalUsd} now need ${next} (from ${ensName})` : `no approver on ${ensName}: trades over $${L.approvalUsd} are held back`);
  approver = next;
}

const lastTrade = new Map<string, number>();
const lastProbe = new Map<string, { at: number; result: Probe }>();
const day = { date: '', start: 0 };
let lastSeq = 0;

interface Probe {
  m: string;
  ok: boolean;
  usd: number;
  ms: number;
  tx?: string;
  sample?: string;
}

interface Pending {
  id: string;
  market: { id: Hex; name: string };
  deltaUsd: number;
  exp: number;
  why: string;
  approver: Address;
}
const pending = new Map<string, Pending>();

/** One sample input every demo service understands (each reads the field it needs). */
const PROBE_BODY = {
  text: 'Hedera settles token transfers in about three seconds and charges fees fixed in US dollars, so sub-cent payments stay predictable.',
  to: 'Spanish',
  code: 'function average(xs) { let t = 0; for (const x of xs) t += x; return t / xs.length; }',
  language: 'javascript',
  question: 'Are fixed, dollar-denominated network fees good for agent micropayments?',
};

/** Buys one call of the agent's service, so the model judges the work it would be betting on. */
async function probe(m: MarketView): Promise<Probe | null> {
  const now = Date.now() / 1000;
  const hit = lastProbe.get(m.name);
  if (hit && now - hit.at < L.probeEverySec) return hit.result;
  const url = await c.names.text(m.name, RECORDS.service).catch(() => null);
  if (!url) return null;
  const started = Date.now();
  let result: Probe;
  try {
    const { response, paid } = await fetchWithPayment(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(PROBE_BODY), signal: AbortSignal.timeout(120_000) },
      payer,
      { maxAmount: usdc(L.probeMaxUsd), assets: payAssets(c) },
    );
    const text = await response.text();
    result = { m: m.name, ok: response.ok, usd: paid ? Number(paid.amount) / 1e6 : 0, ms: Date.now() - started, tx: paid?.transaction, sample: text.slice(0, 700) };
  } catch (e) {
    // over the probe budget or unreachable: the model is told the service was not tested
    result = { m: m.name, ok: false, usd: 0, ms: Date.now() - started, sample: `not tested: ${(e as Error).message.slice(0, 160)}` };
  }
  lastProbe.set(m.name, { at: now, result });
  return result;
}

/** Public profit and loss of an agent that publishes it next to its service. */
async function agentPnl(name: string): Promise<Record<string, unknown> | null> {
  const url = await c.names.text(name, RECORDS.service).catch(() => null);
  if (!url || !url.endsWith('/v1/run')) return null;
  try {
    const r = await fetch(url.replace(/\/v1\/run$/, '/stats'), { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    const s = (await r.json()) as Record<string, number | string>;
    return { calls: s.calls, failedCalls: s.failed, revenueUsd: s.revenueUsd, aiCostUsd: s.aiCostUsd, boughtFromOtherAgentsUsd: s.boughtUsd, profitUsd: s.profitUsd, priceUsd: s.priceUsd, since: s.since };
  } catch {
    return null;
  }
}

/** Last 48 hours of the index, as hourly dollar points (newest last). */
function hourly(points: Awaited<ReturnType<typeof indexHistory>>) {
  const byHour = new Map<number, number>();
  const since = (points.at(-1)?.t ?? 0) - 48 * 3600;
  for (const p of points) if (p.t > since) byHour.set(Math.floor(p.t / 3600), dollars(p.revenue));
  return [...byHour.values()].slice(-48).map((v) => Math.round(v * 100) / 100);
}

interface ModelDecision {
  market: string;
  targetUsd: number;
  confidence: number;
  serviceQuality: 'good' | 'mixed' | 'poor' | 'unknown';
  reasoning: string;
}

const SYSTEM = `You trade perpetual futures on AI agents' revenue on Perp2AI (Hedera testnet).
How the market works:
- Each market tracks one AI agent. The index is that agent's verified revenue over the last 24 hours, in USDC, from x402 payments that independent indexers confirm on Hedera. Wash payments from the owner's wallets are excluded and each payer counts for at most 10%.
- A long position of N dollars gains when the index rises; a short gains when it falls. Positions are marked to the mark price.
- Funding is paid every hour: when the mark is above the index, longs pay shorts (fundingRatePerHour > 0), and the reverse.
- Open interest is capped relative to the agent's revenue, and leverage is capped per market.
Your job: choose a target position (signed dollars: positive long, negative short, 0 flat) for every market, to make money over the next one to three days with controlled risk.
Use the evidence: revenue trend and payer count, funding you would pay or receive, the premium of the mark over the index, the agent's profit and loss (an agent losing money on AI costs may cut service or raise prices), and the sample of its work you paid for (is the output good enough that customers keep paying?).
Be selective: holding the current position is a valid choice. Confidence is your probability the trade is right, from 0 to 1.
Reasoning: one or two plain sentences per market citing the numbers that drove the decision. No hype.`;

async function aiRound() {
  await refreshApprover();
  const markets = await readMarkets();
  const acct0 = await ensureCollateral(usdc(L.margin));
  if (!markets.length) return;
  const now = Math.floor(Date.now() / 1000);
  const today = new Date().toISOString().slice(0, 10);
  const equity = dollars(acct0.equity < 0n ? 0n : BigInt(acct0.equity));
  if (day.date !== today) Object.assign(day, { date: today, start: equity });
  const riskOff = equity < day.start - L.dailyLoss;

  const positions = await Promise.all(markets.map((m) => c.pub.readContract({ ...marketAbi, functionName: 'getAccount', args: [m.id, me] })));
  const current = new Map(markets.map((m, i) => [m.name, notional(positions[i].size, m.index)]));
  let roundCost = 0;
  const probes: Probe[] = [];
  const facts = [];
  for (const [i, m] of markets.entries()) {
    const hist = await indexHistory(c.pub, c.dep.oracle, m.id, BigInt(c.dep.startBlock)).catch(() => []);
    const p = await probe(m);
    if (p) {
      probes.push(p);
      roundCost += p.usd;
    }
    facts.push({
      market: m.name,
      indexUsd: dollars(m.index),
      markUsd: dollars(m.mark),
      premiumOfMark: Number(((Number(m.mark) - Number(m.index)) / Number(m.index)).toFixed(4)),
      fundingRatePerHour: Number(m.fundingRateWad) / 1e18,
      verifiedPayers24h: m.payers,
      indexAgeMinutes: Math.round((now - Number(m.indexUpdatedAt)) / 60),
      revenueGrowthPerDay: Number(growthPerDay(hist).toFixed(4)),
      indexHourly48h: hourly(hist),
      openInterestUsd: { long: Math.round(notional(m.longOI, m.index)), short: Math.round(notional(m.shortOI, m.index)), capPerSide: dollars(m.oiCapNotional) },
      maxLeverage: Number(m.maxLeverageBps) / 10_000,
      yourPositionUsd: Math.round(current.get(m.name)!),
      yourUnrealizedPnlUsd: Math.round(Number(positions[i].unrealizedPnl) / 1e4) / 100,
      agentProfitAndLoss: await agentPnl(m.name),
      paidServiceSample: p ? { ok: p.ok, paidUsd: p.usd, latencyMs: p.ms, response: p.sample } : 'not tested (price above the probe budget or no endpoint)',
    });
  }

  const account = {
    equityUsd: Number(equity.toFixed(2)),
    availableUsd: Number(dollars(acct0.available).toFixed(2)),
    lossTodayUsd: Number(Math.max(0, day.start - equity).toFixed(2)),
    limits: { maxPositionUsd: L.maxPosition, maxGrossUsd: L.maxGross, maxLeverage: L.maxLeverage, maxChangePerRoundUsd: L.maxStep, dailyLossStopUsd: L.dailyLoss, minConfidence: L.minConfidence },
    riskOff,
  };

  let decided: { summary: string; decisions: ModelDecision[] };
  let model = LARGE_MODEL;
  try {
    const r = await chatJson<{ summary: string; decisions: ModelDecision[] }>({
      model: LARGE_MODEL,
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: JSON.stringify({ time: new Date().toISOString(), account, markets: facts }) },
      ],
      schemaName: 'trading_decisions',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string' },
          decisions: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                market: { type: 'string', enum: markets.map((m) => m.name) },
                targetUsd: { type: 'number' },
                confidence: { type: 'number' },
                serviceQuality: { type: 'string', enum: ['good', 'mixed', 'poor', 'unknown'] },
                reasoning: { type: 'string' },
              },
              required: ['market', 'targetUsd', 'confidence', 'serviceQuality', 'reasoning'],
            },
          },
        },
        required: ['summary', 'decisions'],
      },
      maxTokens: 2500,
      effort: 'medium',
      temperature: 0.2,
    });
    decided = r.output;
    model = r.model;
    roundCost += r.costUsd;
  } catch (e) {
    c.log(`no decision this round: ${(e as Error).message}`);
    if (e instanceof BudgetExceeded) return;
    throw e;
  }

  // ---- the limits, in code
  const want = new Map<string, ModelDecision>();
  for (const d of decided.decisions) if (current.has(d.market) && !want.has(d.market)) want.set(d.market, d);
  const plan = markets.map((m) => {
    const d = want.get(m.name);
    const cur = current.get(m.name)!;
    const limits: string[] = [];
    let target = d ? d.targetUsd : cur;
    const conf = Math.max(0, Math.min(1, d?.confidence ?? 0));
    if (!d) limits.push('no decision');
    if (Math.abs(target) > L.maxPosition) {
      target = Math.sign(target) * L.maxPosition;
      limits.push(`position cap $${L.maxPosition}`);
    }
    const mktLev = Number(m.maxLeverageBps) / 10_000;
    const levCap = Math.max(0, equity * Math.min(L.maxLeverage, mktLev));
    if (Math.abs(target) > levCap) {
      target = Math.sign(target) * levCap;
      limits.push(`leverage cap ${Math.min(L.maxLeverage, mktLev)}x`);
    }
    const reduces = Math.abs(target) < Math.abs(cur) && Math.sign(target) !== -Math.sign(cur);
    if (conf < L.minConfidence && !reduces && target !== cur) {
      target = cur;
      limits.push(`confidence ${conf.toFixed(2)} below ${L.minConfidence}`);
    }
    if (riskOff && !reduces && target !== cur) {
      target = Math.abs(target) < Math.abs(cur) ? target : cur;
      limits.push(`daily loss stop $${L.dailyLoss}`);
    }
    return { m, d, cur, target, conf, limits };
  });
  // total size across markets, scaling down only the increases
  const gross = plan.reduce((s, p) => s + Math.abs(p.target), 0);
  const grossCap = Math.min(L.maxGross, equity * L.maxLeverage);
  if (gross > grossCap) {
    const fixed = plan.filter((p) => Math.abs(p.target) <= Math.abs(p.cur)).reduce((s, p) => s + Math.abs(p.target), 0);
    const room = Math.max(0, grossCap - fixed);
    const growing = plan.filter((p) => Math.abs(p.target) > Math.abs(p.cur));
    const asked = growing.reduce((s, p) => s + Math.abs(p.target), 0);
    for (const p of growing) {
      p.target = Math.sign(p.target) * Math.max(Math.abs(p.cur), (Math.abs(p.target) * room) / Math.max(asked, 1e-9));
      p.limits.push(`total size cap $${Math.round(grossCap)}`);
    }
  }

  const decisions: DecisionMessage['decisions'] = [];
  for (const p of plan) {
    let delta = p.target - p.cur;
    if (Math.abs(delta) > L.maxStep) {
      delta = Math.sign(delta) * L.maxStep;
      p.limits.push(`step $${L.maxStep}`);
    }
    const why = p.d?.reasoning ?? '';
    const base = { m: p.m.name, cur: Math.round(p.cur), want: Math.round(p.d?.targetUsd ?? p.cur), conf: Number(p.conf.toFixed(2)), why, ...(p.limits.length ? { lim: p.limits.join('; ') } : {}) };
    if (Math.abs(delta) < L.minTrade) {
      decisions.push({ ...base, fin: Math.round(p.cur), s: p.limits.length && Math.abs(p.target - p.cur) >= L.minTrade ? 'limit' : 'hold' });
      continue;
    }
    const since = now - (lastTrade.get(p.m.name) ?? 0);
    if (since < L.cooldownSec) {
      decisions.push({ ...base, fin: Math.round(p.cur), s: 'limit', lim: [...p.limits, `cooldown ${Math.ceil((L.cooldownSec - since) / 60)} min`].join('; ') });
      continue;
    }
    if (Math.abs(delta) >= L.approvalUsd) {
      await refreshApprover();
      if (!approver) {
        decisions.push({ ...base, fin: Math.round(p.cur), s: 'limit', lim: [...p.limits, `over $${L.approvalUsd} needs a person and none is set`].join('; ') });
        continue;
      }
      const id = `${n}-${now.toString(36)}-${p.m.name.split('.')[0]}`;
      const exp = now + L.approvalTtlSec;
      pending.set(id, { id, market: { id: p.m.id, name: p.m.name }, deltaUsd: Math.round(delta * 100) / 100, exp, why, approver });
      decisions.push({ ...base, fin: Math.round(p.cur + delta), s: 'approval', ap: { id, exp, usd: Math.round(delta * 100) / 100 } });
      continue;
    }
    const r = await execute(p.m, sizeFor(delta, p.m.index));
    if (r.ok) {
      lastTrade.set(p.m.name, now);
      decisions.push({ ...base, fin: Math.round(p.cur + delta), s: 'filled', tx: r.tx });
      c.log(`AI ${delta > 0 ? 'bought' : 'sold'} $${Math.abs(delta).toFixed(0)} of ${p.m.name} @ ${fmtUsd(r.price)}: ${why}`);
    } else {
      decisions.push({ ...base, fin: Math.round(p.cur), s: 'failed', lim: [...p.limits, r.why.slice(0, 80)].join('; ') });
    }
  }

  await publish({
    type: 'perp2ai.decision',
    trader: me,
    name: label,
    at: now,
    model,
    cost: Number(roundCost.toFixed(4)),
    equity: Number(equity.toFixed(2)),
    dayStart: Number(day.start.toFixed(2)),
    summary: decided.summary,
    decisions,
    probes: probes.map(({ sample: _, ...p }) => p),
    ...(approver ? { approver } : {}),
  });
  c.log(`round: ${decided.summary} (${decisions.map((d) => `${labelOf(d.m)} ${d.s}`).join(', ')}; $${roundCost.toFixed(4)})`);
}

const sizeFor = (deltaUsd: number, index: bigint) => BigInt(Math.round((deltaUsd / dollars(index)) * 1e6)) * 10n ** 12n;

/** Posts a decision round to HCS, trimming the reasons to keep it in one 1 KB message. */
async function publish(msg: DecisionMessage) {
  const bytes = (o: unknown) => new TextEncoder().encode(JSON.stringify(o)).length;
  let max = 400;
  let out = msg;
  while (bytes(out) > 1000 && max > 20) {
    max = Math.floor(max * 0.8);
    out = {
      ...msg,
      summary: msg.summary.slice(0, max),
      decisions: msg.decisions.map((d) => ({ ...d, why: d.why.length > max ? `${d.why.slice(0, max - 1)}…` : d.why, ...(d.lim ? { lim: d.lim.slice(0, 80) } : {}) })),
    };
  }
  if (bytes(out) > 1000) out = { ...out, probes: [], decisions: out.decisions.filter((d) => d.s !== 'hold') };
  try {
    const seq = await c.hcs.publisher.publish(c.hcs.agentTopic, JSON.stringify(out));
    c.log(`decision round on HCS ${c.hcs.agentTopic}${seq ? ` #${seq}` : ''}`);
  } catch (e) {
    c.log(`HCS publish failed: ${(e as Error).message.split('\n')[0]}`);
  }
}

/** Equity at the start of today from this trader's last round on HCS, so a restart keeps the stop. */
async function restoreDay() {
  try {
    const r = await fetch(`${c.hcs.mirror}/api/v1/topics/${c.hcs.agentTopic}/messages?order=desc&limit=100`);
    const page = (await r.json()) as { messages?: { message: string; sequence_number: number }[] };
    lastSeq = page.messages?.[0]?.sequence_number ?? 0;
    for (const m of page.messages ?? []) {
      try {
        const msg = JSON.parse(Buffer.from(m.message, 'base64').toString()) as DecisionMessage;
        if (msg.type !== 'perp2ai.decision' || msg.trader?.toLowerCase() !== me.toLowerCase()) continue;
        const date = new Date(msg.at * 1000).toISOString().slice(0, 10);
        if (date === new Date().toISOString().slice(0, 10)) Object.assign(day, { date, start: msg.dayStart });
        for (const d of msg.decisions) if (d.s === 'filled') lastTrade.set(d.m, Math.max(lastTrade.get(d.m) ?? 0, msg.at));
        return;
      } catch {
        continue;
      }
    }
  } catch (e) {
    c.log(`could not read past rounds: ${(e as Error).message}`);
  }
}

/**
 * Approvals for this trader's pending trades: signed ApproveTrade messages posted to the agent topic on
 * HCS, or handed to Perp2AI's site (TRADER_APPROVALS_URL), which only collects them. Either way the
 * trader checks the signature itself; the executed trade is published with the person's signature.
 */
async function approvals() {
  if (!pending.size) return;
  const found: { id: string; signature: Hex }[] = [];
  for (const m of await readTopic(c.hcs.mirror, c.hcs.agentTopic, lastSeq).catch(() => [])) {
    lastSeq = m.sequence;
    try {
      const a = JSON.parse(m.message) as ApprovalMessage;
      if (a.type === 'perp2ai.approval' && a.trader?.toLowerCase() === me.toLowerCase()) found.push({ id: a.id, signature: a.signature });
    } catch {
      continue;
    }
  }
  const inbox = process.env.TRADER_APPROVALS_URL;
  if (inbox) {
    try {
      const r = await fetch(`${inbox}?trader=${me}`, { signal: AbortSignal.timeout(10_000) });
      if (r.ok) for (const a of ((await r.json()) as { approvals?: { id: string; signature: Hex }[] }).approvals ?? []) found.push(a);
    } catch (e) {
      c.log(`approval inbox unreachable: ${(e as Error).message}`);
    }
  }
  for (const a of found) {
    const p = pending.get(a.id);
    if (!p) continue;
    const now = Math.floor(Date.now() / 1000);
    if (now > p.exp) {
      pending.delete(a.id);
      continue;
    }
    const signer = await recoverTypedDataAddress({
      domain: approvalDomain(c.chainId),
      types: approvalTypes,
      primaryType: 'ApproveTrade',
      message: approvalMessage({ trader: me, id: p.id, market: p.market.name, deltaUsd: p.deltaUsd, expires: p.exp }),
      signature: a.signature,
    }).catch(() => null);
    if (!signer || getAddress(signer) !== p.approver) {
      c.log(`ignored approval ${a.id}: not signed by ${p.approver}`);
      continue;
    }
    pending.delete(a.id);
    const mk = await c.pub.readContract({ ...marketAbi, functionName: 'getMarket', args: [p.market.id] });
    const r = await execute(p.market, sizeFor(p.deltaUsd, mk.index));
    const pos = await c.pub.readContract({ ...marketAbi, functionName: 'getAccount', args: [p.market.id, me] });
    const after = Math.round(notional(pos.size, mk.index));
    if (r.ok) lastTrade.set(p.market.name, now);
    await publish({
      type: 'perp2ai.decision', trader: me, name: label, at: now, model: 'approved by a person', cost: 0,
      equity: 0, dayStart: day.start, summary: `Approved trade ${p.id} ${r.ok ? 'filled' : 'failed'}.`,
      decisions: [{
        m: p.market.name, cur: Math.round(after - (r.ok ? p.deltaUsd : 0)), want: Math.round(after), fin: after, conf: 1,
        s: r.ok ? 'filled' : 'failed', why: p.why.slice(0, 200), ap: { id: p.id, exp: p.exp, usd: p.deltaUsd, sig: a.signature },
        ...(r.ok ? { tx: r.tx } : { lim: r.why.slice(0, 80) }),
      }],
      approver: p.approver,
    });
  }
}

/**
 * Liquidation guardian: below 1.5x maintenance margin it adds margin from the wallet, and if the
 * wallet is empty it halves the position losing the most.
 */
async function guard() {
  const acct = await c.pub.readContract({ ...marketAbi, functionName: 'getMarginAccount', args: [me] });
  if (acct.maintenanceMargin === 0n) return;
  const ratio = Number(acct.equity) / Number(acct.maintenanceMargin);
  if (ratio >= env('GUARD_RATIO', 1.5)) return;
  const now = Math.floor(Date.now() / 1000);
  const wanted = (acct.maintenanceMargin * 2n - (acct.equity > 0n ? BigInt(acct.equity) : 0n));
  const wallet = await c.pub.readContract({ address: c.dep.usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [me] });
  let action: DecisionMessage['decisions'][number];
  if (wallet >= wanted && wanted > 0n) {
    await deposit(wanted);
    action = { m: '-', cur: 0, want: 0, fin: 0, conf: 1, s: 'guard', why: `Margin was ${ratio.toFixed(2)}x maintenance; added ${fmtUsd(wanted)} to reach 2x.` };
  } else {
    const markets = await readMarkets();
    const accts = await Promise.all(markets.map((m) => c.pub.readContract({ ...marketAbi, functionName: 'getAccount', args: [m.id, me] })));
    const worst = accts.map((a, i) => ({ a, m: markets[i] })).filter((x) => x.a.size !== 0n).sort((x, y) => Number(x.a.unrealizedPnl - y.a.unrealizedPnl))[0];
    if (!worst) return;
    const cur = notional(worst.a.size, worst.m.index);
    const r = await execute(worst.m, -worst.a.size / 2n);
    action = { m: worst.m.name, cur: Math.round(cur), want: Math.round(cur / 2), fin: Math.round(r.ok ? cur / 2 : cur), conf: 1, s: 'guard', why: `Margin was ${ratio.toFixed(2)}x maintenance and the wallet could not cover it; halved the worst position.`, ...(r.ok ? { tx: r.tx } : { lim: r.why.slice(0, 80) }) };
  }
  c.log(`guardian: ${action.why}`);
  await publish({ type: 'perp2ai.decision', trader: me, name: label, at: now, model: 'guardian', cost: 0, equity: dollars(acct.equity < 0n ? 0n : BigInt(acct.equity)), dayStart: day.start, summary: 'Liquidation guardian acted.', decisions: [action] });
}

// ---------------------------------------------------------------------------------------------- run

const ai = strategy === 'ai' && (llmConfigured() || c.mode === 'local');
if (strategy === 'ai' && !llmConfigured()) c.log('STRATEGY=ai needs OPENROUTER_API_KEY; trading the momentum formula instead');
c.log(`trader ${n} (${ai ? `AI, ${LARGE_MODEL}` : strategy}) ${me}${ai ? `, approver read from ${ensName}` : ''}`);

if (ai && llmConfigured()) {
  await restoreDay();
  // the guardian and approvals run between rounds
  void every(pace(5000, env('GUARD_EVERY_SEC', 120) * 1000), async () => {
    await guard();
    await approvals();
  });
  await sleep(n * 30_000);
  await every(pace(15_000, env('DECIDE_EVERY_MIN', 60) * 60_000), aiRound);
} else {
  await every(pace(7000 + n * 1500, argInt('TRADE_EVERY_SEC', 3 * 3600) * 1000 + n * 600_000), formulaRound);
}
