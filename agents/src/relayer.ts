/**
 * Relayer agent. Reads signed indexer reports from the HCS topic and relays each epoch's quorum to
 * the oracle contract. It also lists agents once they qualify (anyone may), keeps funding accrued,
 * and on sponsored listings writes perp2ai.index and perp2ai.mark to the agent's ENS name.
 */
import { getAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem';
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
import { argInt, ctx, every, pace } from './lib/ctx';

const c = ctx({ name: 'relayer', keyIndex: ROLES.relayer, keyEnv: 'RELAYER_KEY' });

interface Signed {
  signer: Address;
  report: Report;
  signature: Hex;
  name: string;
}
const buckets = new Map<string, Signed[]>();
const nameOf = new Map<Hex, string>();
let lastSeq = 0;
let lastHour = 0;
// every submission costs gas: relay listed markets every RELAY_EVERY_HOURS (within maxIndexAge), and
// unlisted ones as soon as a report says they qualify, otherwise every UNLISTED_EVERY_HOURS
const relayEvery = argInt('RELAY_EVERY_HOURS', 1);
const unlistedEvery = argInt('UNLISTED_EVERY_HOURS', 1);
const lastRelayed = new Map<Hex, bigint>();

async function ingest() {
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
    const signer = await recoverTypedDataAddress({
      domain: oracleDomain(c.chainId, c.dep.oracle),
      types: reportTypes,
      primaryType: 'Report',
      message: report,
      signature: msg.signature,
    });
    const ok = await c.pub.readContract({ address: c.dep.oracle, abi: indexOracleAbi, functionName: 'isIndexer', args: [signer] });
    if (!ok) continue;
    nameOf.set(report.market, msg.name);
    const key = `${report.market}:${report.epoch}`;
    const list = buckets.get(key) ?? [];
    if (!list.some((s) => s.signer === signer)) list.push({ signer, report, signature: msg.signature, name: msg.name });
    buckets.set(key, list);
  }
}

async function relay() {
  const quorum = await c.pub.readContract({ address: c.dep.oracle, abi: indexOracleAbi, functionName: 'quorum' });
  // newest epoch with a quorum per market; older ones are superseded (the oracle only moves forward)
  const newest = new Map<Hex, Signed[]>();
  for (const list of buckets.values()) {
    const { market, epoch } = list[0].report;
    if (list.length < quorum) continue;
    const prev = newest.get(market);
    if (!prev || epoch > prev[0].report.epoch) newest.set(market, list);
  }
  for (const list of newest.values()) {
    const { market, epoch } = list[0].report;
    const current = await c.pub.readContract({ address: c.dep.oracle, abi: indexOracleAbi, functionName: 'getIndex', args: [market] });
    for (const [k, l] of buckets) if (l[0].report.market === market && l[0].report.epoch <= epoch) buckets.delete(k);
    if (epoch <= current.epoch) continue;
    const mkt = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [market] });
    // a zero index says nothing about an unlisted agent, so it is not worth the gas
    if (!(await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [market] })).listed && list[0].report.revenue === 0n) continue;
    const since = current.epoch > 0n ? epoch - (lastRelayed.get(market) ?? current.epoch) : BigInt(1e9);
    if (mkt.listed && since < BigInt(relayEvery)) continue;
    if (!mkt.listed && since < BigInt(unlistedEvery)) {
      const p = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'params' });
      const r = list[0].report;
      if (r.payers < p[10] || r.activeDays < p[11] || r.revenue === 0n) continue;
    }
    lastRelayed.set(market, epoch);
    // the oracle wants signers in increasing order
    const sorted = [...list].sort((a, b) => (BigInt(a.signer) < BigInt(b.signer) ? -1 : 1));
    const hash = await c.wallet.writeContract({
      address: c.dep.oracle,
      abi: indexOracleAbi,
      functionName: 'submit',
      args: [sorted.map((s) => s.report), sorted.map((s) => s.signature)],
    });
    await c.pub.waitForTransactionReceipt({ hash });
    const after = await c.pub.readContract({ address: c.dep.oracle, abi: indexOracleAbi, functionName: 'getIndex', args: [market] });
    c.log(`${list[0].name.padEnd(15)} epoch ${epoch}: median ${fmtUsd(after.revenue)} from ${sorted.length} indexers`);
    await listIfEligible(market, list[0].name);
    await writeSponsoredRecords(market, list[0].name);
  }
}

async function listIfEligible(market: Hex, name: string) {
  const m = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [market] });
  if (m.listed) return;
  try {
    await c.pub.simulateContract({ account: c.wallet.account, address: c.dep.perp, abi: perpMarketAbi, functionName: 'listMarket', args: [name] });
  } catch {
    return; // not enough history or payers yet
  }
  const hash = await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'listMarket', args: [name] });
  await c.pub.waitForTransactionReceipt({ hash });
  c.log(`listed ${name}`);
}

async function writeSponsoredRecords(market: Hex, name: string) {
  const m = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [market] });
  if (!m.sponsored) return;
  try {
    await c.pub.waitForTransactionReceipt({ hash: await c.nameWriter.setText(name, RECORDS.index, m.index.toString()) });
    await c.pub.waitForTransactionReceipt({ hash: await c.nameWriter.setText(name, RECORDS.mark, m.mark.toString()) });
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
await every(pace(1000, 20_000), async () => {
  await ingest();
  await relay();
  await keeper();
});
