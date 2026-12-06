import { encodeFunctionData, erc20Abi, getAddress, isAddress, maxInt256, maxUint256, type Address, type Hex } from 'viem';
import { bestQuote, nodeOf, perpMarketAbi, WAD } from '@perp2ai/core';
import { ApiError, nameParam } from './api';
import { requestQuotes } from './quote-buyer';
import { CHAIN_ID, RPC_URL, deployment, pub } from './server';

type Body = Record<string, unknown>;

export function addressParam(value: unknown, key: string) {
  if (typeof value !== 'string' || !isAddress(value)) throw new ApiError(400, `invalid ${key} address`);
  return getAddress(value);
}

function amount(body: Body, key: string, allowZero = false) {
  const raw = body[key];
  if (typeof raw !== 'string' || !/^\d{1,78}$/.test(raw)) throw new ApiError(400, `${key} must be a decimal string in base units`);
  const n = BigInt(raw);
  if (n > maxUint256 || (!allowZero && n === 0n)) throw new ApiError(400, `${key} out of range`);
  return n;
}

function contracts() {
  const d = deployment();
  if (!d) throw new ApiError(503, 'market contracts unavailable');
  return d;
}

export async function listedMarket(name: unknown, blockNumber?: bigint) {
  if (typeof name !== 'string') throw new ApiError(400, 'market name required');
  const market = nameParam(name);
  const d = contracts();
  const contract = { address: d.perp, abi: perpMarketAbi } as const;
  const m = await pub().readContract({ ...contract, functionName: 'getMarket', args: [nodeOf(market)], blockNumber });
  if (!m.listed) throw new ApiError(404, `${market} is not listed`);
  return { d, contract, m };
}

function transaction(to: Address, data: Hex) {
  return { to, data, value: '0', chainId: CHAIN_ID, rpcUrl: RPC_URL };
}

export async function deposit(body: Body) {
  const from = addressParam(body.from, 'from');
  const n = amount(body, 'amount');
  const { d, m } = await listedMarket(body.market);
  const allowance = await pub().readContract({ address: d.usdc, abi: erc20Abi, functionName: 'allowance', args: [from, d.perp] });
  const transactions = [];
  if (allowance < n) transactions.push(transaction(d.usdc, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [d.perp, n] })));
  transactions.push(transaction(d.perp, encodeFunctionData({ abi: perpMarketAbi, functionName: 'deposit', args: [m.id, n] })));
  return { transactions };
}

export async function withdraw(body: Body) {
  const n = amount(body, 'amount');
  const { d, m } = await listedMarket(body.market);
  return { transaction: transaction(d.perp, encodeFunctionData({ abi: perpMarketAbi, functionName: 'withdraw', args: [m.id, n] })) };
}

export async function tpsl(body: Body) {
  const who = addressParam(body.from, 'from');
  const tp = amount(body, 'takeProfit', true);
  const sl = amount(body, 'stopLoss', true);
  const blockNumber = await pub().getBlockNumber({ cacheTime: 0 });
  const { contract, m } = await listedMarket(body.market, blockNumber);
  const a = await pub().readContract({ ...contract, functionName: 'getAccount', args: [m.id, who], blockNumber });
  if (tp || sl) {
    if (!a.size) throw new ApiError(409, 'no open position');
    if (tp && (a.size > 0n ? tp <= m.mark : tp >= m.mark)) throw new ApiError(400, 'takeProfit must be on the profitable side of the mark');
    if (sl && (a.size > 0n ? sl >= m.mark : sl <= m.mark)) throw new ApiError(400, 'stopLoss must be on the loss side of the mark');
  }
  return { transaction: transaction(contract.address, encodeFunctionData({ abi: perpMarketAbi, functionName: 'setTrigger', args: [m.id, tp, sl] })) };
}

export async function order(body: Body, close: boolean) {
  const taker = addressParam(body.taker, 'taker');
  const { contract, m } = await listedMarket(body.market);
  let size: bigint;
  if (close) {
    const a = await pub().readContract({ ...contract, functionName: 'getAccount', args: [m.id, taker] });
    if (!a.size) throw new ApiError(409, 'no open position');
    size = -a.size;
  } else {
    if (body.side !== 'long' && body.side !== 'short') throw new ApiError(400, 'side must be long or short');
    if ((body.size === undefined) === (body.usd === undefined)) throw new ApiError(400, 'provide exactly one of size or usd');
    if (body.reduceOnly !== undefined && typeof body.reduceOnly !== 'boolean') throw new ApiError(400, 'reduceOnly must be boolean');
    const magnitude = body.size === undefined ? amount(body, 'usd') * WAD / m.mark : amount(body, 'size');
    if (magnitude === 0n || magnitude > maxInt256) throw new ApiError(400, 'size out of range');
    size = body.side === 'long' ? magnitude : -magnitude;
    if (body.reduceOnly) {
      const a = await pub().readContract({ ...contract, functionName: 'getAccount', args: [m.id, taker] });
      if ((size > 0n && size > -a.size) || (size < 0n && size < -a.size)) throw new ApiError(409, 'order must only reduce the current position');
    }
  }
  const { quotes, failures } = await requestQuotes(m.name, size, taker);
  const best = bestQuote(quotes);
  if (!best) throw new ApiError(503, `no maker supplied a matching quote${failures.length ? ` (${failures.map(f => `${f.maker.name}: ${f.error}`).join('; ')})` : ''}`);
  const data = encodeFunctionData({ abi: perpMarketAbi, functionName: 'trade', args: [best.quote, best.signature] });
  return { quote: best.quote, signature: best.signature, quotes, failures: failures.map(f => ({ maker: f.maker.name, error: f.error })), transaction: transaction(contract.address, data) };
}

export async function accountSummary(who: Address) {
  const d = contracts();
  const blockNumber = await pub().getBlockNumber({ cacheTime: 0 });
  const contract = { address: d.perp, abi: perpMarketAbi, blockNumber } as const;
  const token = { address: d.usdc, abi: erc20Abi, blockNumber } as const;
  const [markets, params, walletUsdc, allowance] = await Promise.all([
    pub().readContract({ ...contract, functionName: 'getMarkets' }),
    pub().readContract({ ...contract, functionName: 'params' }),
    // on Hedera these revert for a wallet that has never held the token: that wallet has 0
    pub().readContract({ ...token, functionName: 'balanceOf', args: [who] }).catch(() => 0n),
    pub().readContract({ ...token, functionName: 'allowance', args: [who, d.perp] }).catch(() => 0n),
  ]);
  const mmOfImBps = BigInt(params[2]);
  const rows = await Promise.all(markets.map(async m => {
    const args = [m.id, who] as const;
    const a = await pub().readContract({ ...contract, functionName: 'getAccount', args });
    if (!a.size && !a.collateral) return null;
    const [trigger, fundingAccrued] = await Promise.all([
      pub().readContract({ ...contract, functionName: 'getTrigger', args }),
      pub().readContract({ ...contract, functionName: 'pendingFunding', args }),
    ]);
    const absSize = a.size < 0n ? -a.size : a.size;
    const notional = absSize * m.mark / WAD;
    // Solve equity(price) = maintenance(price), keeping collateral and leverage fixed.
    const numerator = (a.size * a.entry - a.collateral * WAD) * m.maxLeverageBps;
    const denominator = a.size * m.maxLeverageBps - absSize * mmOfImBps;
    const threshold = denominator ? numerator / denominator : null;
    return {
      market: m.name, side: a.size > 0n ? 'long' : a.size < 0n ? 'short' : 'flat', size: a.size, notional, entry: a.entry,
      mark: m.mark, index: m.index, margin: a.collateral, equity: a.equity, unrealizedPnl: a.equity - a.collateral,
      initialMargin: a.initialMargin, maintenanceMargin: a.maintenanceMargin,
      estimatedLiquidationPrice: threshold !== null && threshold > 0n ? threshold : null,
      leverageWad: a.equity > 0n ? notional * WAD / a.equity : null, liquidatable: a.liquidatable, fundingAccrued, trigger,
    };
  }));
  return { address: who, blockNumber, walletUsdc, allowance, markets: rows.filter(row => row !== null) };
}
