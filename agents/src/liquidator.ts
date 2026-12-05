/**
 * Liquidator agent. Watches every account and liquidates unhealthy ones for a fee, keeping the
 * market solvent. The HIP-1215 scheduled health check is the backstop if this bot is offline.
 */
import { ROLES, fmtUsd, perpMarketAbi, shortAddr } from '@perp2ai/core';
import { ctx, every, pace } from './lib/ctx';

const c = ctx({ name: 'liquidator', keyIndex: ROLES.liquidator, keyEnv: 'LIQUIDATOR_KEY' });

c.log(`liquidator ${c.wallet.account.address} watching all markets`);
await every(pace(2000, 60_000), async () => {
  const markets = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarkets' });
  for (const m of markets) {
    const traders = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'traders', args: [m.id] });
    for (const who of traders) {
      if (who.toLowerCase() === c.dep.perp.toLowerCase()) continue;
      const a = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getAccount', args: [m.id, who] });
      if (!a.liquidatable) continue;
      try {
        const hash = await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'liquidate', args: [m.id, who] });
        await c.pub.waitForTransactionReceipt({ hash });
        c.log(`liquidated ${shortAddr(who)} on ${m.name}: equity ${fmtUsd(a.equity)} under maintenance ${fmtUsd(a.maintenanceMargin)}`);
      } catch (e) {
        c.log(`liquidate ${shortAddr(who)} failed: ${(e as Error).message.split('\n')[0]}`);
      }
    }
  }
});
