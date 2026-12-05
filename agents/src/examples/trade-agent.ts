/** Run with pnpm trade-agent against a running local stack. Uses a fresh local test wallet per run. */
import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { tradingClient, type UnsignedTx } from '../lib/trading-client';

const client = await tradingClient(privateKeyToAccount(generatePrivateKey()));
const { address, request, send, portfolio, contracts } = client;
const market = process.env.TRADE_MARKET ?? 'research.perp2ai.eth';
const api = '/api/v1';
const accountMarket = async () => (await portfolio()).markets.find(row => row.market === market);
const amount = '100000000';
const signed: string[] = [];

await request('/api/faucet', { address });
const start = await portfolio();
assert(BigInt(start.walletUsdc) >= BigInt(amount));
const deposit = await request<{ transactions: UnsignedTx[] }>(api + '/tx/deposit', { market, from: address, amount });
assert.equal(deposit.transactions.length, 2);
signed.push(await send(deposit.transactions[0], contracts.usdc));
signed.push(await send(deposit.transactions[1], contracts.perp));
assert.equal((await accountMarket())?.margin, amount);
console.log('Deposited 100 USDC');

const open = await request<{ transaction: UnsignedTx; quote: { size: string }; quotes: unknown[] }>(api + '/orders/quote', {
  market, side: 'long', usd: '10000000', taker: address,
});
assert(open.quotes.length > 0 && BigInt(open.quote.size) > 0n);
signed.push(await send(open.transaction, contracts.perp));
const position = await accountMarket();
assert(position && position.size === open.quote.size);
console.log(`Opened long size ${position.size} from ${open.quotes.length} maker quote(s)`);

const tp = (BigInt(position.mark) * 2n).toString();
const sl = (BigInt(position.mark) / 2n).toString();
const trigger = await request<{ transaction: UnsignedTx }>(api + '/tx/tpsl', { market, from: address, takeProfit: tp, stopLoss: sl });
signed.push(await send(trigger.transaction, contracts.perp));
assert.deepEqual((await accountMarket())?.trigger, { takeProfit: tp, stopLoss: sl });
const funding = await request<{ rateWad: string; nextFundingTime: string; history: unknown[] }>(api + '/markets/' + market + '/funding');
assert(/^-?\d+$/.test(funding.rateWad) && BigInt(funding.nextFundingTime) > 0n && Array.isArray(funding.history));
console.log(`Verified both triggers and read hourly funding ${funding.rateWad} WAD`);

const close = await request<{ transaction: UnsignedTx; quote: { size: string } }>(api + '/orders/close', { market, taker: address });
assert.equal(BigInt(close.quote.size), -BigInt(position.size));
signed.push(await send(close.transaction, contracts.perp));
const flat = await accountMarket();
assert(flat && flat.size === '0' && BigInt(flat.margin) > 0n);
assert.deepEqual(flat.trigger, { takeProfit: '0', stopLoss: '0' });
const beforeWithdraw = await portfolio();
const withdraw = await request<{ transaction: UnsignedTx }>(api + '/tx/withdraw', { market, amount: flat.margin });
signed.push(await send(withdraw.transaction, contracts.perp));
const final = await portfolio();
assert.equal(BigInt(final.walletUsdc), BigInt(beforeWithdraw.walletUsdc) + BigInt(flat.margin));
assert(!final.markets.some(row => row.market === market));
console.log(`Closed and withdrew ${flat.margin} base units. ${signed.length} wallet transactions confirmed.`);
