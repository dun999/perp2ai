/**
 * Relayer agent. Reads signed indexer reports from the HCS topic and relays each epoch's quorum to
 * the oracle contract. It also lists agents once they qualify (anyone may), keeps funding accrued,
 * and on sponsored listings writes perp2ai.index and perp2ai.mark to the agent's ENS name.
 */
import { getAddress, parseEther, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import {
  RECORDS,
  ROLES,
  fmtUsd,
  indexOracleAbi,
  oracleDomain,
  perpMarketAbi,
  readTopic,
  reportFromJson,
  reportTypes,
  type Report,
  type ReportMessage,
} from '@perp2ai/core';
import { argInt, ctx, every, indexEpochSeconds, pace } from './lib/ctx';

const c = ctx({ name: 'relayer', keyIndex: ROLES.relayer, keyEnv: 'RELAYER_KEY' });

interface Signed {
  signer: Address;
  report: Report;
  signature: Hex;
  name: string;
}
const buckets = new Map<string, Signed[]>();
const listingCandidates = new Map<Hex, string>();
const listed = new Set<Hex>();
let lastSeq = 0;
let lastHour = 0;
const epochSec = BigInt(indexEpochSeconds());
const relayMinSec = BigInt(argInt('RELAY_MIN_SEC', 60));
if (relayMinSec <= 0n) throw new Error('RELAY_MIN_SEC must be positive');
// below this balance, only keep-alive updates go on-chain so listed markets never expire
const reserve = parseEther(process.env.RELAY_RESERVE_HBAR ?? '3');
let lowNoted = false;

async function ingest(minEpoch: bigint) {
  const msgs = await readTopic(c.hcs.mirror, c.hcs.topic, lastSeq);
  for (const m of msgs) {
    lastSeq = m.sequence;
    let msg: ReportMessage;
    try {
      msg = JSON.parse(m.message);
    } catch {
      continue;
    }
    if (msg.type !== 'perp2ai.report' || msg.report?.agentId === undefined) continue;
    const report = reportFromJson(msg.report);
    if (report.epoch < minEpoch) continue;
    const signer = await recoverTypedDataAddress({
      domain: oracleDomain(c.chainId, c.dep.oracle),
      types: reportTypes,
      primaryType: 'Report',
      message: report,
      signature: msg.signature,
    });
    const ok = await c.pub.readContract({ address: c.dep.oracle, abi: indexOracleAbi, functionName: 'isIndexer', args: [signer] });
    if (!ok) continue;
    const key = `${report.market}:${report.epoch}`;
    const list = buckets.get(key) ?? [];
    if (!list.some((s) => s.signer === signer)) list.push({ signer, report, signature: msg.signature, name: msg.name });
    buckets.set(key, list);
  }
  return msgs.length;
}

/** Match IndexOracle.submit, including integer rounding for an even quorum. */
function median(values: bigint[]) {
  values.sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2n;
}

function resultChanged(list: Signed[], quorum: number, current: Omit<Report, 'market'>) {
  const reports = list.map((s) => s.report);
  const votes = new Map<bigint, number>();
  for (const r of reports) votes.set(r.agentId, (votes.get(r.agentId) ?? 0) + 1);
  const ids = [...votes].filter(([, count]) => count >= quorum);
  const owner = reports[0].owner.toLowerCase();
  return median(reports.map((r) => r.revenue)) !== current.revenue ||
    median(reports.map((r) => BigInt(r.payers))) !== BigInt(current.payers) ||
    median(reports.map((r) => BigInt(r.activeDays))) !== BigInt(current.activeDays) ||
    median(reports.map((r) => BigInt(r.volBps))) !== BigInt(current.volBps) ||
    (ids.length === 1 ? ids[0][0] : 0n) !== current.agentId ||
    (owner !== current.owner.toLowerCase() && reports.every((r) => r.owner.toLowerCase() === owner));
}

async function relay(now: bigint, quorum: number, minEpoch: bigint, maxAge: bigint) {
  // newest epoch with a quorum per market; older ones are superseded (the oracle only moves forward)
  const newest = new Map<Hex, Signed[]>();
  for (const [key, list] of buckets) {
    const { market, epoch } = list[0].report;
    if (epoch < minEpoch) {
      buckets.delete(key);
      continue;
    }
    if (list.length < quorum) continue;
    const prev = newest.get(market);
    if (!prev || epoch > prev[0].report.epoch) newest.set(market, list);
  }
  for (const list of newest.values()) {
    const { name, report: { market, epoch } } = list[0];
    try {
      const current = await c.pub.readContract({ address: c.dep.oracle, abi: indexOracleAbi, functionName: 'getIndex', args: [market] });
      for (const [k, l] of buckets) {
        if (l[0].report.market === market && (l[0].report.epoch < epoch || l[0].report.epoch <= current.epoch)) buckets.delete(k);
      }
      if (!listed.has(market) && current.revenue && current.agentId) listingCandidates.set(market, name);
      if (epoch <= current.epoch || now < current.updatedAt + relayMinSec) continue;
      // refresh an unchanged index at half its lifetime so a quiet market does not expire
      const stale = current.updatedAt > 0n && now >= current.updatedAt + maxAge / 2n;
      // Keep this bucket: another valid signature can change its median before submission.
      if (!stale && !resultChanged(list, quorum, current)) continue;
      // a zero index for an agent that never had one says nothing, so it is not worth the gas
      if (current.revenue === 0n && median(list.map((x) => x.report.revenue)) === 0n) continue;
      if (!stale && c.chainId !== 31337 && (await c.pub.getBalance({ address: c.wallet.account.address })) < reserve) {
        if (!lowNoted) c.log(`HBAR below ${process.env.RELAY_RESERVE_HBAR ?? '3'}: only keep-alive index updates until topped up`);
        lowNoted = true;
        continue;
      }
      lowNoted = false;
      const sorted = [...list].sort((a, b) => (BigInt(a.signer) < BigInt(b.signer) ? -1 : 1));
      const hash = await c.wallet.writeContract({
        address: c.dep.oracle, abi: indexOracleAbi, functionName: 'submit',
        args: [sorted.map((s) => s.report), sorted.map((s) => s.signature)],
      });
      if ((await c.pub.waitForTransactionReceipt({ hash })).status !== 'success') throw new Error('index submission reverted');
      const after = await c.pub.readContract({ address: c.dep.oracle, abi: indexOracleAbi, functionName: 'getIndex', args: [market] });
      c.log(`${name.padEnd(15)} epoch ${epoch}: median ${fmtUsd(after.revenue)} from ${sorted.length} indexers`);
      if (!listed.has(market) && after.revenue && after.agentId) {
        listingCandidates.set(market, name);
        await listIfEligible(market, name);
      }
      await writeSponsoredRecords(market, name);
    } catch (e) {
      c.log(`${name}: ${(e as Error).message.split('\n')[0]}`);
    }
  }
}

async function listIfEligible(market: Hex, name: string) {
  const m = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [market] });
  if (m.listed) {
    listed.add(market);
    listingCandidates.delete(market);
    return;
  }
  try {
    await c.pub.simulateContract({ account: c.wallet.account, address: c.dep.perp, abi: perpMarketAbi, functionName: 'listMarket', args: [name] });
  } catch {
    return; // not enough history or payers yet
  }
  const hash = await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'listMarket', args: [name] });
  if ((await c.pub.waitForTransactionReceipt({ hash })).status !== 'success') return;
  listed.add(market);
  listingCandidates.delete(market);
  c.log(`listed ${name}`);
}

async function writeSponsoredRecords(market: Hex, name: string) {
  const m = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [market] });
  if (!m.sponsored) return;
  try {
    await c.namesPub.waitForTransactionReceipt({ hash: await c.nameWriter.setText(name, RECORDS.index, m.index.toString()) });
    await c.namesPub.waitForTransactionReceipt({ hash: await c.nameWriter.setText(name, RECORDS.mark, m.mark.toString()) });
  } catch (e) {
    c.log(`${name}: could not write ENS records (${(e as Error).message.split('\n')[0]})`);
  }
}

/** Hourly keeper duties: accrue funding and run the health check sweep. On Hedera the sweep is
 *  also scheduled on-chain through HIP-1215, so it runs even if this process is down. */
async function keeper() {
  const block = await c.pub.getBlock();
  const hour = Math.floor(Number(block.timestamp) / 3600);
  if (hour < lastHour + argInt('FUNDING_EVERY_HOURS', 1)) return;
  lastHour = hour;
  const ids = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'marketIds' });
  for (const id of ids) {
    try {
      const h1 = await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'accrueFunding', args: [id] });
      await c.pub.waitForTransactionReceipt({ hash: h1 });
      // locally the keeper sweeps every hour; on Hedera the sweep is a HIP-1215 schedule that re-arms
      // itself, and the keeper only arms it (anyone may) when a market has none pending
      const [enabled, next] = await Promise.all([
        c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'scheduleEnabled' }),
        c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'nextHealthCheckAt', args: [id] }),
      ]);
      if (c.mode === 'local' || (enabled && Number(next) + 3600 < Number(block.timestamp))) {
        const h2 = await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'healthCheck', args: [id] });
        await c.pub.waitForTransactionReceipt({ hash: h2 });
        if (c.mode !== 'local') c.log(`armed the HIP-1215 health check for ${id.slice(0, 10)}`);
      }
    } catch {
      // stale index for this market: the next report fixes it
    }
  }
}

c.log(`relayer ${getAddress(c.wallet.account.address)} reading HCS topic ${c.hcs.topic}`);
await every(pace(1000, 5000), async () => {
  const [block, params, quorum] = await Promise.all([
    c.pub.getBlock(),
    c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'params' }),
    c.pub.readContract({ address: c.dep.oracle, abi: indexOracleAbi, functionName: 'quorum' }),
  ]);
  const minEpoch = (block.timestamp - params[12]) / epochSec;
  // On restart, drain the topic before spending gas on a superseded quorum.
  while (await ingest(minEpoch) === 100) { /* another HCS page */ }
  for (const [market, name] of listingCandidates) {
    await listIfEligible(market, name).catch((e) => c.log(`${name}: ${(e as Error).message.split('\n')[0]}`));
  }
  await relay(block.timestamp, quorum, minEpoch, params[12]);
  await keeper();
});
