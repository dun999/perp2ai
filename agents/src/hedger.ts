/**
 * Hedger agent: an agent owner locking in its own income. It opts its agent into a sponsored
 * listing, shorts part of its own revenue (insiders may only short, capped at R), and discloses
 * the hedge in its ENS records.
 */
import { DEMO_AGENTS, RECORDS, WAD, bestQuote, buyQuotes, discoverMakers, fmtUsd, mockUsdcAbi, nodeOf, perpMarketAbi, usdc, MAX_ALLOWANCE } from '@perp2ai/core';
import { MODE, ctx, every, pace, payerFor, revertReason } from './lib/ctx';

const agent = DEMO_AGENTS.find((a) => a.name === (process.env.HEDGE_AGENT ?? 'summarizer.perp2ai.eth'))!;
const name = process.env.HEDGE_AGENT ?? agent.name;
const c = ctx({ name: `hedger ${name}`, keyIndex: agent.ownerIndex, keyEnv: 'OWNER_KEY' });
const me = c.wallet.account.address;
const id = nodeOf(name);
const hedgeShare = Number(process.env.HEDGE_SHARE ?? 0.25);
let done = false;

c.log(`hedger for ${name} (${me})`);
await every(pace(4000, 300_000), async () => {
  if (done) return;
  const m = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [id] });
  if (!m.listed) return;

  if (!m.sponsored && (agent.sponsored || MODE === 'hedera')) {
    await c.pub.waitForTransactionReceipt({ hash: await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'setSponsored', args: [id, true] }) });
    c.log(`${name}: sponsored listing on`);
  }

  const acct = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getAccount', args: [id, me] });
  const target = -BigInt(Math.round(hedgeShare * 1e6)) * 10n ** 12n;
  if (acct.size <= target) {
    done = true;
    return;
  }
  const margin = m.index / 2n;
  const account = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarginAccount', args: [me] });
  if (account.available < margin / 2n) {
    await c.pub.waitForTransactionReceipt({ hash: await c.wallet.writeContract({ address: c.dep.usdc, abi: mockUsdcAbi, functionName: 'approve', args: [c.dep.perp, MAX_ALLOWANCE] }) });
    await c.pub.waitForTransactionReceipt({ hash: await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'deposit', args: [margin - account.available] }) });
  }
  const size = target - acct.size;
  const { quotes } = await buyQuotes({ makers: await discoverMakers(c.pub, c.dep.perp, c.names), market: name, size, taker: me, payer: payerFor(c), maxFee: usdc(0.05) });
  const best = bestQuote(quotes);
  if (!best) return;
  try {
    await c.pub.simulateContract({ account: c.wallet.account, address: c.dep.perp, abi: perpMarketAbi, functionName: 'trade', args: [best.quote, best.signature] });
  } catch (e) {
    return c.log(`${name}: hedge not filled yet (${revertReason(e)})`);
  }
  const r = await c.pub.waitForTransactionReceipt({ hash: await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'trade', args: [best.quote, best.signature] }) });
  if (r.status !== 'success') return;
  const units = Number(-target) / Number(WAD);
  const disclosure = `short ${units.toFixed(2)} of daily revenue (cap 1.00 = ${fmtUsd(m.index)})`;
  await c.namesPub.waitForTransactionReceipt({ hash: await c.nameWriter.setText(name, RECORDS.hedge, disclosure) });
  c.log(`${name}: hedged, ${disclosure}, disclosed in ${RECORDS.hedge}`);
  done = true;
});
