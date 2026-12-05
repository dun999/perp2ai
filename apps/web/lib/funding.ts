import { HOUR, WAD, indexOracleAbi, perpMarketAbi } from '@perp2ai/core';
import { listedMarket } from './trading';
import { pub } from './server';

export async function marketFunding(name: string) {
  const p = pub();
  const block = await p.getBlock();
  const { d, m } = await listedMarket(name, block.number);
  const start = BigInt(d.startBlock);
  const windowStart = block.number - 8191n;
  const logs = await p.getContractEvents({
    address: d.perp, abi: perpMarketAbi, eventName: 'FundingAccrued', args: { market: m.id }, strict: true,
    fromBlock: start > windowStart ? start : windowStart, toBlock: block.number,
  });
  const recent = logs.slice(-24);
  const history: { hour: bigint; premium: bigint; rateWad: bigint }[] = [];
  if (recent.length) {
    // Replay changes in log order. Index reports and parameter changes can share an accrual's block.
    const fromBlock = recent[0].blockNumber;
    const range = { fromBlock, toBlock: recent[recent.length - 1].blockNumber, strict: true } as const;
    const before = fromBlock - 1n;
    const [indexes, changes, previousIndex, previousDivisor] = await Promise.all([
      p.getContractEvents({ ...range, address: d.oracle, abi: indexOracleAbi, eventName: 'IndexUpdated', args: { market: m.id } }),
      p.getContractEvents({ ...range, address: d.perp, abi: perpMarketAbi, eventName: 'ParamsSet' }),
      before >= start ? p.readContract({ address: d.oracle, abi: indexOracleAbi, functionName: 'getIndex', args: [m.id], blockNumber: before }).then(i => i.revenue) : 0n,
      before >= start ? p.readContract({ address: d.perp, abi: perpMarketAbi, functionName: 'params', blockNumber: before }).then(params => BigInt(params[6])) : 24n,
    ]);
    let index = previousIndex;
    let divisor = previousDivisor;
    const events = [...indexes, ...changes, ...recent].sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
    for (const e of events) {
      if (e.eventName === 'IndexUpdated') index = e.args.revenue;
      else if (e.eventName === 'ParamsSet') divisor = BigInt(e.args.params.fundingDivisor);
      else history.push({ hour: e.args.hour, premium: e.args.premium, rateWad: e.args.premium * WAD / index / divisor });
    }
  }
  return {
    market: m.name, rateWad: m.fundingRateWad,
    whoPays: m.fundingRateWad > 0n ? 'longs pay shorts' : m.fundingRateWad < 0n ? 'shorts pay longs' : 'none',
    nextFundingTime: (block.timestamp / BigInt(HOUR) + 1n) * BigInt(HOUR), history,
  };
}
