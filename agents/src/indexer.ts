/**
 * Indexer agent. Every hour (epoch) it computes each agent's trailing revenue (INDEX_WINDOW: 24 hours on testnet) from outside
 * payers, from public payment records, signs a report and posts it to the Hedera Consensus Service.
 * Several independent indexers run; the oracle keeps the median.
 */
import { zeroAddress, type Address } from 'viem';
import {
  DAY,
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
  type PayerProfile,
  type Report,
  type ReportMessage,
} from '@perp2ai/core';
import { RevenueFeedback } from './lib/revenue-feedback';
import { argInt, chainNow, ctx, every, pace } from './lib/ctx';

const n = argInt('INDEXER', 0);
const c = ctx({ name: `indexer-${n}`, keyIndex: ROLES.indexers[n], keyEnv: 'INDEXER_KEY' });
const me = c.wallet.account.address;
const base = process.env.PUBLIC_URL ?? (c.mode === 'local' ? `http://127.0.0.1:${process.env.WEB_PORT ?? 3000}` : undefined);
if (!c.dep.identityRegistry || !c.dep.reputationRegistry || !base) throw new Error('ERC-8004 registries and public API URL required');
const registry = c.dep.identityRegistry;
const feedback = new RevenueFeedback(c, c.dep.reputationRegistry, base.replace(/\/$/, ''));
// payers must be this old to count; 14 days by default, shorter on a fresh testnet
const rules = { minPayerAgeSec: Number(process.env.MIN_PAYER_AGE_DAYS ?? 14) * DAY };
const extra = (process.env.AGENTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * Agents to index: listed markets, names given in AGENTS, and every name the permissionless registrar
 * has issued. A registered name with no payments yet is skipped quietly instead of reported as zero.
 */
async function targets(): Promise<{ name: string; always: boolean }[]> {
  const listed = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarkets' });
  const always = new Set([...listed.map((m) => m.name), ...extra, ...(c.mode === 'local' ? DEMO_AGENTS.map((a) => a.name) : [])]);
  const registered = c.agentNames ? (await c.agentNames.index.all().catch(() => [])).map((r) => agentName(r.label, c.agentNames!.parent)) : [];
  // market makers sell quotes, not a service: their names are not agents to index
  const makers = new Set((await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'makers' }))[1]);
  return [...always].map((name) => ({ name, always: true })).concat(registered.filter((n) => !always.has(n) && !makers.has(n)).map((name) => ({ name, always: false })));
}

const profiles = new Map<string, PayerProfile>();
const profiledAt = new Map<string, number>();

async function indexOne(name: string, epoch: number, now: number, always = true) {
  const agent = await c.names.addr(name);
  if (!agent) return c.log(`${name}: no address record, skipped`);
  const ownerAddr = await c.names.owner(name);
  const agentId = await c.revenue.partyId(agent);
  const ownerId = ownerAddr ? await c.revenue.partyId(ownerAddr).catch(() => ownerAddr.toLowerCase()) : null;

  const payments = await c.revenue.payments(agent, now - 14 * DAY, now);
  if (!always && payments.length === 0) return;
  for (const p of new Set(payments.map((x) => x.from))) {
    if (!profiles.has(p) || epoch - (profiledAt.get(p) ?? 0) >= 12) {
      profiles.set(p, await c.revenue.profile(p));
      profiledAt.set(p, epoch);
    }
  }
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
  if (sequence && report.agentId) {
    // reputation is a by-product; a failed post (e.g. low HBAR) must never stop revenue reporting
    try {
      const endpoint = (await c.names.text(name, RECORDS.service)) || (await c.names.text(name, RECORDS.quote)) || '';
      await feedback.publish(msg, sequence, endpoint);
    } catch (e) {
      c.log(`reputation post for ${name} failed: ${(e as Error).message.split('\n')[0]}`);
    }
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

let lastEpoch = 0;
c.log(`indexer ${n} (${me}) posting to HCS topic ${c.hcs.topic}, payers count after ${rules.minPayerAgeSec / DAY} days`);
await every(pace(1500, 30_000), async () => {
  const now = await chainNow(c.pub);
  const epoch = Math.floor(now / 3600);
  if (epoch <= lastEpoch) return;
  for (const { name, always } of await targets()) await indexOne(name, epoch, now, always).catch((e) => c.log(`${name}: ${(e as Error).message.split('\n')[0]}`));
  lastEpoch = epoch;
});
