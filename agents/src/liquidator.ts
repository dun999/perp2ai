/** Liquidate unhealthy accounts and fill mark-price triggers using signed maker quotes. */
import {
  ROLES, bestQuote, buyQuotes, discoverMakers, perpDomain, perpMarketAbi, shortAddr, usdc,
  type MakerInfo,
} from '@perp2ai/core';
import { ctx, every, pace, payerFor, revertReason } from './lib/ctx';

const c = ctx({ name: 'liquidator', keyIndex: ROLES.liquidator, keyEnv: 'LIQUIDATOR_KEY' });
const contract = { address: c.dep.perp, abi: perpMarketAbi } as const;
const payer = payerFor(c);

c.log(`liquidator ${c.wallet.account.address} watching all markets`);
await every(pace(2000, 60_000), async () => {
  const markets = await c.pub.readContract({ ...contract, functionName: 'getMarkets' });
  let makers: MakerInfo[] | undefined;
  const byId = new Map(markets.map(m => [m.id, m]));
  const traders = new Set((await Promise.all(markets.map(m =>
    c.pub.readContract({ ...contract, functionName: 'traders', args: [m.id] })
  ))).flat());
  for (const who of traders) {
    if (who.toLowerCase() === c.dep.perp.toLowerCase()) continue;
    const account = await c.pub.readContract({ ...contract, functionName: 'getMarginAccount', args: [who] }).catch(error => {
      c.log(`keeper ${shortAddr(who)}: ${revertReason(error)}`);
      return null;
    });
    if (!account) continue;
    for (const id of account.openMarkets) {
      const m = byId.get(id);
      if (!m) continue;
      try {
        const args = [m.id, who] as const;
        const a = await c.pub.readContract({ ...contract, functionName: 'getAccount', args });
        if (!a.size) continue;
        // This flag reflects the whole account after any preceding liquidation receipt.
        if (a.liquidatable) {
          const hash = await c.wallet.writeContract({ ...contract, functionName: 'liquidate', args });
          const r = await c.pub.waitForTransactionReceipt({ hash });
          c.log(`liquidation ${shortAddr(who)} on ${m.name}: ${r.status}`);
          continue;
        }
        const { takeProfit, stopLoss } = await c.pub.readContract({ ...contract, functionName: 'getTrigger', args });
        if (!takeProfit && !stopLoss) continue;
        const { mark } = await c.pub.readContract({ ...contract, functionName: 'getMarket', args: [m.id] });
        const tp = takeProfit > 0n && (a.size > 0n ? mark >= takeProfit : mark <= takeProfit);
        const sl = stopLoss > 0n && (a.size > 0n ? mark <= stopLoss : mark >= stopLoss);
        if (!tp && !sl) continue;
        makers ??= await discoverMakers(c.pub, c.dep.perp, c.names);
        const { quotes } = await buyQuotes({
          makers: makers.filter(maker => maker.address.toLowerCase() !== who.toLowerCase()),
          market: m.name, size: -a.size, taker: who, payer, maxFee: usdc(0.1),
          domain: perpDomain(c.chainId, c.dep.perp), assets: [c.dep.usdc],
        });
        const best = bestQuote(quotes);
        if (!best) continue;
        const hash = await c.wallet.writeContract({ ...contract, functionName: 'executeTrigger', args: [best.quote, best.signature] });
        const r = await c.pub.waitForTransactionReceipt({ hash });
        c.log(`trigger ${shortAddr(who)} on ${m.name}: ${r.status}`);
      } catch (e) {
        c.log(`keeper ${shortAddr(who)} on ${m.name}: ${revertReason(e)}`);
      }
    }
  }
});
