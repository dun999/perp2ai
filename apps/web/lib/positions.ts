import { getAddress, type Address } from 'viem';
import { WAD, agentName, registeredAgents, tradeHistory } from '@perp2ai/core';
import { listedMarket } from './trading';
import { namesConfig } from './agents';
import { pub } from './server';

/**
 * Open interest of one market, split into longs and shorts, and every open position in it. Anyone
 * who ever traded the market is read from the chain; holders that own a name are shown by name.
 */
export async function marketPositions(name: string) {
  const p = pub();
  const block = await p.getBlockNumber({ cacheTime: 0 });
  const { d, contract, m } = await listedMarket(name, block);
  const trades = await tradeHistory(p, d.perp, m.id, BigInt(d.startBlock));
  const holders = [...new Set(trades.flatMap((t) => [getAddress(t.taker), getAddress(t.maker)]))];

  const cfg = namesConfig();
  const byOwner = new Map<Address, string>();
  if (cfg) {
    const regs = await registeredAgents(cfg.client, cfg.registrar, cfg.startBlock).catch(() => []);
    for (const r of regs) byOwner.set(getAddress(r.owner), agentName(r.label, cfg.parent));
  }

  const accounts = await Promise.all(
    holders.map(async (address) => ({ address, a: await p.readContract({ ...contract, functionName: 'getAccount', args: [m.id, address], blockNumber: block }) })),
  );
  const positions = accounts
    .filter(({ a }) => a.size !== 0n)
    .map(({ address, a }) => {
      const size = a.size < 0n ? -a.size : a.size;
      return {
        address,
        name: byOwner.get(address) ?? null,
        side: a.size > 0n ? ('long' as const) : ('short' as const),
        size: a.size.toString(),
        notional: ((size * m.mark) / WAD).toString(),
        entry: a.entry.toString(),
        margin: a.collateral.toString(),
        unrealizedPnl: (a.equity - a.collateral).toString(),
      };
    })
    .sort((x, y) => Number(BigInt(y.notional) - BigInt(x.notional)));

  const side = (s: 'long' | 'short') => {
    const rows = positions.filter((x) => x.side === s);
    return { positions: rows.length, notional: rows.reduce((t, x) => t + BigInt(x.notional), 0n).toString() };
  };
  return {
    market: m.name,
    mark: m.mark.toString(),
    index: m.index.toString(),
    openInterest: {
      size: m.longOI.toString(),
      notional: ((m.longOI * m.mark) / WAD).toString(),
      cap: m.oiCapNotional.toString(),
      used: m.oiCapNotional > 0n ? Number((m.longOI * m.index) / WAD) / Number(m.oiCapNotional) : 0,
      long: side('long'),
      short: side('short'),
    },
    positions,
  };
}
