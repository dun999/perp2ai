/**
 * Trader agent. Buys the index feed, forms a view on each agent's revenue, discovers market makers
 * through ENS, buys a quote from each over x402, and settles the best one on-chain.
 * STRATEGY=momentum goes with revenue growth; STRATEGY=fade bets the premium is overdone.
 */
import {
  ROLES,
  WAD,
  bestQuote,
  buyQuotes,
  discoverMakers,
  fmtPct,
  fmtUsd,
  growthPerDay,
  indexHistory,
  mockUsdcAbi,
  perpMarketAbi,
  usdc, MAX_ALLOWANCE,} from '@perp2ai/core';
import { argInt, ctx, every, pace, payerFor, revertReason, rng } from './lib/ctx';

const n = argInt('TRADER', 0);
const strategy = process.env.STRATEGY ?? (n % 2 === 0 ? 'momentum' : 'fade');
const c = ctx({ name: `trader-${n}`, keyIndex: ROLES.traders[n], keyEnv: 'TRADER_KEY' });
const me = c.wallet.account.address;
const payer = payerFor(c);
const rand = rng(100 + n);

async function ensureCollateral(index: bigint) {
  const acct = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarginAccount', args: [me] });
  const want = index / 2n;
  if (acct.collateral >= want / 2n) return acct;
  const amount = want - acct.collateral;
  const allowance = await c.pub.readContract({ address: c.dep.usdc, abi: mockUsdcAbi, functionName: 'allowance', args: [me, c.dep.perp] });
  if (allowance < amount) {
    await c.pub.waitForTransactionReceipt({ hash: await c.wallet.writeContract({ address: c.dep.usdc, abi: mockUsdcAbi, functionName: 'approve', args: [c.dep.perp, MAX_ALLOWANCE] }) });
  }
  await c.pub.waitForTransactionReceipt({ hash: await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'deposit', args: [amount] }) });
  c.log(`deposited ${fmtUsd(amount)} margin`);
  return c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarginAccount', args: [me] });
}

c.log(`trader ${n} (${strategy}) ${me}`);
await every(pace(7000 + n * 1500, argInt('TRADE_EVERY_SEC', 3 * 3600) * 1000 + n * 600_000), async () => {
  const markets = (await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarkets' })).filter((m) => m.listed);
  if (!markets.length) return;
  const m = markets[Math.floor(rand() * markets.length)];
  const [acct, position] = await Promise.all([
    ensureCollateral(m.index),
    c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getAccount', args: [m.id, me] }),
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

  const makers = await discoverMakers(c.pub, c.dep.perp, c.names);
  const { quotes, failures } = await buyQuotes({ makers, market: m.name, size: delta, taker: me, payer, maxFee: usdc(0.05) });
  for (const f of failures) c.log(`${f.maker.name}: ${f.error}`);
  const best = bestQuote(quotes);
  if (!best) return;
  try {
    await c.pub.simulateContract({ account: c.wallet.account, address: c.dep.perp, abi: perpMarketAbi, functionName: 'trade', args: [best.quote, best.signature] });
  } catch (e) {
    return c.log(`skipped ${m.name}: ${revertReason(e)}`);
  }
  const hash = await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'trade', args: [best.quote, best.signature] });
  const r = await c.pub.waitForTransactionReceipt({ hash });
  c.log(
    `${r.status === 'success' ? 'filled' : 'FAILED'} ${m.name} ${delta > 0n ? 'buy' : 'sell'} ${(Math.abs(Number(delta)) / 1e18).toFixed(3)} @ ${fmtUsd(best.quote.price)}` +
      ` from ${best.maker.name} (best of ${quotes.length}, growth ${fmtPct(growth)} vs premium ${fmtPct(premium)})`,
  );
});
