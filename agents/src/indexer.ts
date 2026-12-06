/**
 * Indexer agent. Report outside revenue when payments arrive or leave the index window, at most once
 * per shared report bucket (INDEX_REPORT_MIN). Quiet agents get a heartbeat in a shared time bucket.
 * Several independent indexers run; the oracle keeps the median.
 */
import { zeroAddress, type Address } from 'viem';
import {
  DAY, HOUR, indexOracleAbi,
  DEMO_AGENTS,
  ROLES, RECORDS, resolveIdentity,
  activeDays,
  computeIndex,
  bucketSeries,
  indexVolatilityBps,
  INDEX_WINDOW,
  fmtUsd,
  agentName,
  nodeOf,
  oracleDomain,
  perpMarketAbi,
  reportToJson,
  reportTypes,
  type PayerProfile, type Payment,
  type Report,
  type ReportMessage,
} from '@perp2ai/core';
import { RevenueFeedback } from './lib/revenue-feedback';
import { argInt, ctx, every, indexEpochSeconds } from './lib/ctx';

const n = argInt('INDEXER', 0);
const c = ctx({ name: `indexer-${n}`, keyIndex: ROLES.indexers[n], keyEnv: 'INDEXER_KEY' });
const me = c.wallet.account.address;
const base = process.env.PUBLIC_URL ?? (c.mode === 'local' ? `http://127.0.0.1:${process.env.WEB_PORT ?? 3000}` : undefined);
if (!c.dep.identityRegistry || !c.dep.reputationRegistry || !base) throw new Error('ERC-8004 registries and public API URL required');
const registry = c.dep.identityRegistry;
const feedback = new RevenueFeedback(c, c.dep.reputationRegistry, base.replace(/\/$/, ''));
// payers must be this old to count; 14 days by default, shorter on a fresh testnet
const rules = { minPayerAgeSec: Number(process.env.MIN_PAYER_AGE_DAYS ?? 14) * DAY };
const pollSec = argInt('INDEX_POLL_SEC', c.mode === 'local' ? 2 : 5);
const epochSec = indexEpochSeconds();
// payments leaving the window are picked up by this regular report, not one report per expiry (HBAR)
const heartbeatSec = argInt('INDEX_HEARTBEAT_MIN', 60) * 60;
if (![pollSec, heartbeatSec].every((v) => Number.isSafeInteger(v) && v > 0) || heartbeatSec < epochSec) {
  throw new Error('Index intervals must be positive seconds and the heartbeat must cover at least one epoch');
}
const heartbeatEpochs = Math.floor(heartbeatSec / epochSec);
// new payments wait for the next shared report bucket, so all indexers sign the same epoch and post less HCS (HBAR)
const reportEpochs = Math.max(1, Math.round((argInt('INDEX_REPORT_MIN', 1) * 60) / epochSec));
if (!Number.isSafeInteger(reportEpochs)) throw new Error('INDEX_REPORT_MIN must be a positive number of minutes');
const extra = (process.env.AGENTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * Agents to index: listed markets, names given in AGENTS, and every name the permissionless registrar
 * has issued that has a service record.
 */
let targetCache: { at: number; list: Promise<{ name: string; always: boolean }[]> } | undefined;
function targets() {
  const now = Date.now();
  if (!targetCache || now - targetCache.at > 60_000) {
    const list = readTargets();
    list.catch(() => { if (targetCache?.list === list) targetCache = undefined; });
    targetCache = { at: now, list };
  }
  return targetCache.list;
}

async function readTargets(): Promise<{ name: string; always: boolean }[]> {
  const listed = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarkets' });
  const always = new Set([...listed.map((m) => m.name), ...extra, ...(c.mode === 'local' ? DEMO_AGENTS.map((a) => a.name) : [])]);
  const registered = c.agentNames ? (await c.agentNames.index.all().catch(() => [])).map((r) => agentName(r.label, c.agentNames!.parent)) : [];
  return [...always].map((name) => ({ name, always: true })).concat(registered.filter((n) => !always.has(n)).map((name) => ({ name, always: false })));
}

const profileReads = new Map<string, { at: number; result: Promise<PayerProfile> }>();
async function payerProfile(payer: string, now: number) {
  let read = profileReads.get(payer);
  if (!read || now - read.at >= 12 * HOUR) {
    read = { at: now, result: c.revenue.profile(payer) };
    profileReads.set(payer, read);
  }
  try {
    return await read.result;
  } catch (e) {
    if (profileReads.get(payer) === read) profileReads.delete(payer);
    throw e;
  }
}

let feedbackQueue = Promise.resolve();

interface AgentState {
  address: Address;
  cursor?: string;
  payments: Payment[];
  dirty: boolean;
  last?: Report;
  checkQuorum: boolean;
}
const states = new Map<string, AgentState>();

// ENS lives on Sepolia: read each name's service and payment address every few minutes, not every poll
const nameCache = new Map<string, { at: number; agent: Address | null }>();
async function agentAddress(name: string, always: boolean, now: number) {
  const hit = nameCache.get(name);
  if (hit && now - hit.at < 300) return hit.agent;
  const agent = !always && !(await c.names.text(name, RECORDS.service)) ? null : ((await c.names.addr(name)) as Address | null);
  nameCache.set(name, { at: now, agent });
  return agent;
}

async function indexOne(name: string, head: { number: bigint; timestamp: bigint }, always: boolean) {
  const now = Number(head.timestamp);
  const agent = await agentAddress(name, always, now);
  if (!agent) return;
  const epoch = Math.floor(now / epochSec);
  const since = now - 14 * DAY;
  let state = states.get(name);
  if (!state || state.address !== agent) {
    // Keep the last signed epoch even if the name changes payment address mid-bucket.
    state = { address: agent, payments: [], dirty: true, last: state?.last, checkQuorum: false };
    states.set(name, state);
  }
  const batch = await c.revenue.paymentUpdates(agent, since, head, state.cursor);
  state.payments = state.payments.filter((p) => p.timestamp >= since).concat(batch.payments);
  state.cursor = batch.cursor;
  state.dirty ||= batch.payments.length > 0;
  const last = state.last;
  if (last && last.epoch >= BigInt(epoch)) return;
  const heartbeat = !last || Math.floor(Number(last.epoch) / heartbeatEpochs) < Math.floor(epoch / heartbeatEpochs);
  if (!heartbeat && epoch % reportEpochs !== 0) return;
  if (!state.dirty && !heartbeat && last) {
    if (!state.checkQuorum) return;
    // A payment near a bucket boundary can split the votes. Rejoin in the next
    // bucket if the oracle still lacks this result.
    const ix = await c.pub.readContract({ address: c.dep.oracle, abi: indexOracleAbi, functionName: 'getIndex', args: [last.market] });
    if (ix.revenue === last.revenue && ix.payers === last.payers && ix.activeDays === last.activeDays &&
        ix.volBps === last.volBps && ix.agentId === last.agentId && ix.owner.toLowerCase() === last.owner.toLowerCase()) {
      state.checkQuorum = false;
      return;
    }
  }

  const ownerAddr = await c.names.owner(name);
  const agentId = await c.revenue.partyId(agent);
  const ownerId = ownerAddr ? await c.revenue.partyId(ownerAddr).catch(() => ownerAddr.toLowerCase()) : null;
  const payments = state.payments;
  const profiles = new Map<string, PayerProfile>();
  for (const payer of new Set(payments.map((p) => p.from))) profiles.set(payer, await payerProfile(payer, now));
  const r = computeIndex({ agent: agentId, owner: ownerId, payments, profiles, now, rules });
  // the same filters over 14 days give the outside-payer history used for volatility and age
  const r14 = computeIndex({ agent: agentId, owner: ownerId, payments, profiles, now, rules: { ...rules, windowSec: 14 * DAY } });
  const outside = new Set([...r14.perPayer.keys()].filter((p) => !r14.dropped.ownerFunded.includes(p) && !r14.dropped.noHistory.includes(p)));
  const eligible = (p: { from: string }) => outside.has(p.from.toLowerCase());
  // hourly buckets for a one-day window, daily buckets for a week, over the last three windows
  const bucket = INDEX_WINDOW >= 7 * DAY ? DAY : 3600;
  const buckets = bucketSeries(payments, now, bucket, Math.min(14 * DAY, 3 * INDEX_WINDOW) / bucket, eligible);

  const identity = await resolveIdentity(c.pub, c.names, c.chainId, registry, name);
  const report: Report = {
    agentId: identity?.verified ? identity.agentId : 0n,
    market: nodeOf(name),
    epoch: BigInt(epoch),
    revenue: r.revenue,
    payers: r.payers,
    activeDays: activeDays(payments.filter(eligible), now),
    volBps: indexVolatilityBps(buckets, INDEX_WINDOW / bucket),
    owner: (ownerAddr ?? zeroAddress) as Address,
  };
  const signature = await c.wallet.signTypedData({ domain: oracleDomain(c.chainId, c.dep.oracle), types: reportTypes, primaryType: 'Report', message: report });
  const msg: ReportMessage = { type: 'perp2ai.report', name, indexer: me, report: reportToJson(report), signature };
  const sequence = await c.hcs.publisher.publish(c.hcs.topic, JSON.stringify(msg));
  state.checkQuorum = state.dirty;
  state.dirty = false;
  state.last = report;
  if (sequence && report.agentId) {
    // Serialize writes from this reputation wallet without delaying other agents' reports.
    feedbackQueue = feedbackQueue.then(async () => {
      const endpoint = (await c.names.text(name, RECORDS.service)) || (await c.names.text(name, RECORDS.quote)) || '';
      await feedback.publish(msg, sequence, endpoint);
    }).catch((e) => {
      c.log(`reputation post for ${name} failed: ${(e as Error).message.split('\n')[0]}`);
    });
  }

  const drops = [
    r.dropped.ownerFunded.length && `${r.dropped.ownerFunded.length} owner-funded`,
    r.dropped.noHistory.length && `${r.dropped.noHistory.length} without history`,
    r.capped.length && `${r.capped.length} capped at 10%`,
  ].filter(Boolean);
  c.log(
    `${name.padEnd(15)} ${fmtUsd(r.revenue).padStart(8)} from ${String(r.payers).padStart(2)} payers` +
      ` (raw ${fmtUsd(r.rawRevenue)}${drops.length ? '; dropped ' + drops.join(', ') : ''}) vol ${(report.volBps / 100).toFixed(1)}%`,
  );
}

c.log(`indexer ${n} (${me}) posting to HCS topic ${c.hcs.topic}, payers count after ${rules.minPayerAgeSec / DAY} days`);
const inFlight = new Set<string>();
await every(pollSec * 1000, async () => {
  const [head, agents] = await Promise.all([c.pub.getBlock(), targets()]);
  for (const { name, always } of agents) {
    if (inFlight.has(name)) continue;
    inFlight.add(name);
    void indexOne(name, head, always)
      .catch((e) => c.log(`${name}: ${(e as Error).message.split('\n')[0]}`))
      .finally(() => inFlight.delete(name));
  }
});
