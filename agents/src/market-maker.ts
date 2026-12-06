/**
 * Market-maker agent. Sells firm, signed quotes over x402 and earns the spread (and the quote fees),
 * funding itself from the market it makes. Traders find it through its ENS name: the address
 * record is its signing key and perp2ai.quote is this endpoint.
 */
import { getAddress, isAddress, type Hex } from 'viem';
import {
  DEMO_MAKERS,
  WAD,
  growthPerDay,
  indexHistory,
  nodeOf,
  perpDomain,
  perpMarketAbi,
  quoteToJson,
  quoteTypes,
  usdc,
  mockUsdcAbi,
  fmtUsd,
  type Quote,
  type QuoteResponse, MAX_ALLOWANCE,} from '@perp2ai/core';
import { argInt, chainNow, ctx, every, pace, paymentsFor } from './lib/ctx';
import { json, serve, x402 } from './lib/http';

const demo = DEMO_MAKERS[argInt('MAKER', 0)];
const name = process.env.MAKER_NAME ?? demo.name;
const port = argInt('MAKER_PORT', demo.port);
const spreadBps = argInt('SPREAD_BPS', demo.spreadBps);
const fee = usdc(Number(process.env.QUOTE_FEE ?? demo.quoteFee));
const c = ctx({ name, keyIndex: demo.index, keyEnv: 'MAKER_KEY' });
const me = c.wallet.account.address;
const payments = await paymentsFor(c);
// the local chain runs an hour every few seconds, so quotes there live for hours of chain time
const ttl = argInt('QUOTE_TTL', c.mode === 'local' ? 6 * 3600 : 180);
const BPS = 10_000n;

async function ensureRegistered() {
  const current = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'makerName', args: [me] });
  if (current === name) return;
  const hash = await c.wallet.writeContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'registerMaker', args: [name] });
  await c.pub.waitForTransactionReceipt({ hash });
  c.log(`registered as ${name}`);
}

/** Fund one account for the combined open-interest caps of all listed markets. */
async function ensureCollateral() {
  const contract = { address: c.dep.perp, abi: perpMarketAbi } as const;
  const [markets, account] = await Promise.all([
    c.pub.readContract({ ...contract, functionName: 'getMarkets' }),
    c.pub.readContract({ ...contract, functionName: 'getMarginAccount', args: [me] }),
  ]);
  const target = markets.reduce((sum, m) => sum + 2n * m.oiCapNotional, 0n);
  if (account.equity >= target / 2n) return;
  const wallet = await c.pub.readContract({ address: c.dep.usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [me] }).catch(() => 0n);
  // deposit what the wallet holds when the caps ask for more
  const amount = target - account.equity < wallet ? target - account.equity : wallet;
  if (amount <= 0n) return;
  const allowance = await c.pub.readContract({ address: c.dep.usdc, abi: mockUsdcAbi, functionName: 'allowance', args: [me, c.dep.perp] });
  if (allowance < amount) {
    await c.pub.waitForTransactionReceipt({
      hash: await c.wallet.writeContract({ address: c.dep.usdc, abi: mockUsdcAbi, functionName: 'approve', args: [c.dep.perp, MAX_ALLOWANCE] }),
    });
  }
  await c.pub.waitForTransactionReceipt({
    hash: await c.wallet.writeContract({ ...contract, functionName: 'deposit', args: [amount] }),
  });
  c.log(`deposited ${fmtUsd(amount)} across ${markets.length} markets`);
}

/** Fair value = index projected 3 days ahead on its recent trend, skewed against inventory. */
async function price(market: Hex, size: bigint) {
  const m = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [market] });
  if (!m.listed || m.index === 0n) throw new Error('market not live');
  const hist = await indexHistory(c.pub, c.dep.oracle, market, BigInt(c.dep.startBlock));
  const g = Math.max(-0.15, Math.min(0.15, growthPerDay(hist) * 3));
  const acct = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getAccount', args: [market, me] });
  const skewBps = BigInt(Math.round(-(Number(acct.size) / 1e18) * 150)); // long inventory lowers quotes
  const fair = (m.index * BigInt(Math.round((1 + g) * 10_000))) / BPS;
  const side = size > 0n ? 1n : -1n;
  let p = (fair * (BPS + side * BigInt(spreadBps) + skewBps)) / BPS;
  const band = (m.index * 45n) / 100n;
  if (p > m.index + band) p = m.index + band;
  if (p < m.index - band) p = m.index - band;
  return { p, m };
}

serve(port, async (req) => {
  const url = new URL(req.url);
  if (url.pathname === '/') return json({ maker: me, name, spreadBps, quoteFee: fee.toString() });
  if (url.pathname !== '/quote') return json({ error: 'not found' }, 404);

  const marketName = url.searchParams.get('market') ?? '';
  const sizeRaw = url.searchParams.get('size') ?? '';
  const taker = url.searchParams.get('taker') ?? '';
  if (!marketName || !/^-?\d+$/.test(sizeRaw) || !isAddress(taker)) return json({ error: 'market, size (wad) and taker required' }, 400);
  const size = BigInt(sizeRaw);
  if (size === 0n) return json({ error: 'size must be non-zero' }, 400);
  const market = nodeOf(marketName);

  // refuse before charging when the quote could never settle
  const m = await c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [market] });
  if (!m.listed) return json({ error: `${marketName} is not listed` }, 404);
  const [takerAcct, mine, params, minOiCap] = await Promise.all([
    c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getAccount', args: [market, getAddress(taker)] }),
    c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'getAccount', args: [market, me] }),
    c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'params' }),
    c.pub.readContract({ address: c.dep.perp, abi: perpMarketAbi, functionName: 'minOiCap' }),
  ]);
  const pos = (x: bigint) => (x > 0n ? x : 0n);
  const longOIAfter = m.longOI + pos(takerAcct.size + size) - pos(takerAcct.size) + pos(mine.size - size) - pos(mine.size);
  // the same cap the contract enforces: oiCapBps of one day's revenue, or minOiCap of notional if larger
  const capRevenue = (WAD * BigInt(params[3])) / BPS;
  const capFloor = m.index > 0n ? (minOiCap * WAD) / m.index : 0n;
  if (longOIAfter > m.longOI && longOIAfter > (capFloor > capRevenue ? capFloor : capRevenue)) return json({ error: 'open interest cap reached' }, 409);

  const resource = {
    url: process.env.PUBLIC_URL ? `${process.env.PUBLIC_URL.replace(/\/$/, '')}/quote${url.search}` : url.toString(),
    description: `${name}: firm quote on ${marketName}`,
    mimeType: 'application/json',
    serviceName: name,
  };
  const gate = await x402(req, resource, await payments.accepts(fee, me), payments.facilitator);
  if (!gate.paid) return gate.response;
  const paid = await gate.settle();
  if (!paid.ok) return paid.response;

  const { p } = await price(market, size);
  const quote: Quote = {
    market,
    maker: me,
    taker: getAddress(taker),
    size,
    price: p,
    expiry: BigInt((await chainNow(c.pub)) + ttl),
    nonce: BigInt(Math.floor(Math.random() * 2 ** 48)) * 65_536n + BigInt(Math.floor(Math.random() * 65_536)),
  };
  const signature = await c.wallet.signTypedData({ domain: perpDomain(c.chainId, c.dep.perp), types: quoteTypes, primaryType: 'Quote', message: quote });
  const body: QuoteResponse = { maker: me, makerName: name, quote: quoteToJson(quote), signature };
  c.log(`quote ${marketName} ${size > 0n ? 'buy' : 'sell'} ${(Number(size < 0n ? -size : size) / 1e18).toFixed(3)} @ ${fmtUsd(p)} (fee paid ${paid.settle.transaction})`);
  return json(body, 200, paid.header);
});

await ensureRegistered();
c.log(`${name} quoting on :${port}, spread ${spreadBps / 100}%, ${Number(fee) / 1e6} USDC per quote`);
for (const r of payments.routes) c.log(`x402: ${r.asset} settles via ${r.via} (fee payer ${r.feePayer})`);
await every(pace(5000, 120_000), ensureCollateral);
