import { BaseError, ContractFunctionRevertedError, encodeFunctionData, erc20Abi, getAddress, isAddress, maxInt256, maxUint256, type Address, type Hex } from 'viem';
import { bestQuote, fmtUsd, nodeOf, perpMarketAbi, WAD } from '@perp2ai/core';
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
  const d = contracts();
  const allowance = await pub().readContract({ address: d.usdc, abi: erc20Abi, functionName: 'allowance', args: [from, d.perp] });
  const transactions = [];
  if (allowance < n) transactions.push(transaction(d.usdc, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [d.perp, n] })));
  transactions.push(transaction(d.perp, encodeFunctionData({ abi: perpMarketAbi, functionName: 'deposit', args: [n] })));
  return { transactions };
}

export async function withdraw(body: Body) {
  const n = amount(body, 'amount');
  const d = contracts();
  return { transaction: transaction(d.perp, encodeFunctionData({ abi: perpMarketAbi, functionName: 'withdraw', args: [n] })) };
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
  const { quotes, failures, expired } = await requestQuotes(m.name, size, taker);
  const best = bestQuote(quotes);
  if (!best) {
    if (expired) throw new ApiError(409, 'The quotes expired. Request a new quote.');
    if (failures.some(f => /open interest cap/i.test(f.error))) {
      throw new ApiError(409, 'This trade would exceed the market’s open interest limit. Reduce the order size.');
    }
    throw new ApiError(503, `no maker supplied a matching quote${failures.length ? ` (${failures.map(f => `${f.maker.name}: ${f.error}`).join('; ')})` : ''}`);
  }
  const trade = { ...contract, functionName: 'trade', args: [best.quote, best.signature] } as const;
  try {
    await pub().simulateContract({ ...trade, account: taker });
  } catch (error) {
    const revert = error instanceof BaseError ? error.walk(e => e instanceof ContractFunctionRevertedError) : undefined;
    if (!(revert instanceof ContractFunctionRevertedError)) throw error;
    switch (revert.data?.errorName) {
      case 'InsufficientMargin': {
        if (String(revert.data.args?.[0]).toLowerCase() === best.quote.maker.toLowerCase()) {
          throw new ApiError(409, 'The maker has too little margin to fill this order. Request another quote.');
        }
        const [account, current] = await Promise.all([
          pub().readContract({ ...contract, functionName: 'getMarginAccount', args: [taker] }),
          pub().readContract({ ...contract, functionName: 'getAccount', args: [m.id, taker] }),
        ]);
        const nextSize = current.size + best.quote.size;
        const nextNotional = (nextSize < 0n ? -nextSize : nextSize) * best.quote.price / WAD;
        const additional = nextNotional * 10_000n / m.maxLeverageBps - current.initialMargin;
        const estimate = additional > 0n ? ` At the quoted price this adds about ${fmtUsd(additional, 2)} of initial margin.` : '';
        throw new ApiError(409, `Not enough margin.${estimate} Your account has ${fmtUsd(account.available, 2)} available. Deposit USDC or reduce the order size.`);
      }
      case 'OpenInterestCap': throw new ApiError(409, 'This trade would exceed the market’s open interest limit. Reduce the order size.');
      case 'StaleIndex': throw new ApiError(409, 'An index price is out of date. Try again after the next update.');
      case 'QuoteExpired': throw new ApiError(409, 'This quote expired. Request a new quote.');
      case 'TooManyMarkets': throw new ApiError(409, 'A party to this trade already has positions in eight markets.');
      case 'InsiderMustBeShort': throw new ApiError(409, 'The agent owner can only hold a short position in this market.');
      default: throw new ApiError(409, 'The contract rejected this trade. Check the order and request a new quote.');
    }
  }
  const data = encodeFunctionData(trade);
  return { quote: best.quote, signature: best.signature, quotes, failures: failures.map(f => ({ maker: f.maker.name, error: f.error })), transaction: transaction(contract.address, data) };
}

export async function accountSummary(who: Address) {
  const d = contracts();
  const client = pub();
  const block = await client.getBlock({ blockTag: 'latest' });
  const blockNumber = block.number;
  const contract = { address: d.perp, abi: perpMarketAbi, blockNumber } as const;
  const token = { address: d.usdc, abi: erc20Abi, blockNumber } as const;
  const [account, params, walletUsdc, allowance] = await Promise.all([
    client.readContract({ ...contract, functionName: 'getMarginAccount', args: [who] }),
    client.readContract({ ...contract, functionName: 'params' }),
    // On Hedera these calls can revert for a wallet that has never held the token.
    client.readContract({ ...token, functionName: 'balanceOf', args: [who] }).catch(() => 0n),
    client.readContract({ ...token, functionName: 'allowance', args: [who, d.perp] }).catch(() => 0n),
  ]);
  const { collateral, equity, initialMargin, maintenanceMargin, available } = account;
  const rows = await Promise.all(account.openMarkets.map(async id => {
    const args = [id, who] as const;
    const [m, a, trigger] = await Promise.all([
      client.readContract({ ...contract, functionName: 'getMarket', args: [id] }),
      client.readContract({ ...contract, functionName: 'getAccount', args }),
      client.readContract({ ...contract, functionName: 'getTrigger', args }),
    ]);
    const absSize = a.size < 0n ? -a.size : a.size;
    const notional = absSize * m.mark / WAD;
    // Hold funding and every other position fixed. Only this position's PnL and maintenance vary.
    const fixedEquity = equity - a.unrealizedPnl;
    const otherMaintenance = maintenanceMargin - a.maintenanceMargin;
    const numerator = (a.size * a.entry + (otherMaintenance - fixedEquity) * WAD) * m.maxLeverageBps;
    const denominator = a.size * m.maxLeverageBps - absSize * BigInt(params[2]);
    const threshold = denominator !== 0n ? numerator / denominator : null;
    const fresh = m.index > 0n && block.timestamp <= m.indexUpdatedAt + params[12];
    const position = {
      market: m.name, side: a.size > 0n ? 'long' : 'short', size: a.size.toString(), notional: notional.toString(),
      entry: a.entry.toString(), mark: m.mark.toString(), index: m.index.toString(), unrealizedPnl: a.unrealizedPnl.toString(),
      initialMargin: a.initialMargin.toString(), maintenanceMargin: a.maintenanceMargin.toString(),
      estimatedLiquidationPrice: threshold !== null && threshold > 0n ? threshold.toString() : null,
      leverageWad: equity > 0n ? (notional * WAD / equity).toString() : null,
      liquidatable: a.liquidatable, fundingAccrued: a.pendingFunding.toString(),
      trigger: { takeProfit: trigger.takeProfit.toString(), stopLoss: trigger.stopLoss.toString() },
    };
    return { fresh, position };
  }));
  const withdrawable = collateral > 0n && rows.every(row => row.fresh) ? (available < collateral ? available : collateral) : 0n;
  return {
    address: who, blockNumber: blockNumber.toString(), walletUsdc: walletUsdc.toString(), allowance: allowance.toString(),
    collateral: collateral.toString(), equity: equity.toString(), initialMargin: initialMargin.toString(),
    maintenanceMargin: maintenanceMargin.toString(), available: available.toString(), withdrawable: withdrawable.toString(),
    markets: rows.map(row => row.position),
  };
}
