/** Local stdio MCP adapter. Set TRADE_AGENT_KEY to the funded Anvil wallet used by these tools. */
import { createInterface } from 'node:readline';
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex } from 'viem';
import { tradingClient, type UnsignedTx } from './lib/trading-client';

const key = process.env.TRADE_AGENT_KEY;
if (!key || !/^0x[\da-f]{64}$/i.test(key)) throw new Error('TRADE_AGENT_KEY must contain a local wallet key');
const { request, send, portfolio, contracts, address } = await tradingClient(privateKeyToAccount(key as Hex));
const market = { type: 'string', description: 'Listed ENS market name' };
const amount = { type: 'string', pattern: '^[0-9]+$', description: 'USDC base units (6 decimals)' };
function tool(name: string, description: string, properties: Record<string, object>, required = Object.keys(properties)) {
  return { name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required } };
}
const tools = [
  tool('markets', 'List markets, index and mark prices.', {}),
  tool('revenue', 'Read recent daily revenue for an agent.', { market }),
  tool('account', 'Read the signing wallet, margin and positions.', {}),
  tool('funding', 'Read hourly funding and recent accruals.', { market }),
  tool('quote', 'Buy signed maker quotes. Set execute=true to sign and send the best trade. Supply exactly one of size and usd.', {
    market, side: { enum: ['long', 'short'] }, size: { type: 'string', description: 'Positive size in WAD' }, usd: amount,
    reduceOnly: { type: 'boolean' }, execute: { type: 'boolean' },
  }, ['market', 'side']),
  tool('close', 'Quote and sign a full close of the wallet position.', { market }),
  tool('deposit', 'Sign approval if needed and deposit USDC for all markets.', { amount }),
  tool('withdraw', 'Sign a margin withdrawal to this wallet.', { amount }),
  tool('tpsl', 'Sign mark-price triggers. Zero disables a leg.', { market, takeProfit: amount, stopLoss: amount }),
];

async function call(name: string, args: Record<string, unknown>) {
  const api = '/api/v1';
  if (name === 'markets') return request(api + '/markets');
  if (name === 'account') return portfolio();
  if (name === 'deposit') {
    const { transactions } = await request<{ transactions: UnsignedTx[] }>(api + '/tx/deposit', { from: address, amount: args.amount });
    if (transactions.length !== 1 && transactions.length !== 2) throw new Error('unexpected deposit transactions');
    const hashes: Hex[] = [];
    for (const [i, tx] of transactions.entries()) hashes.push(await send(tx, i === transactions.length - 1 ? contracts.perp : contracts.usdc));
    return { hashes };
  }
  if (name === 'withdraw') {
    const result = await request<{ transaction: UnsignedTx }>(api + '/tx/withdraw', { amount: args.amount });
    return { ...result, hash: await send(result.transaction, contracts.perp) };
  }
  if (typeof args.market !== 'string' || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.eth$/.test(args.market)) throw new Error('valid market name required');
  const market = args.market;
  if (name === 'revenue') return request(`${api}/agents/${market}/revenue`);
  if (name === 'funding') return request(`${api}/markets/${market}/funding`);
  if (name === 'quote') {
    const { execute = false, ...order } = args;
    if (typeof execute !== 'boolean') throw new Error('execute must be boolean');
    const result = await request<{ transaction: UnsignedTx }>(api + '/orders/quote', { ...order, taker: address });
    return execute ? { ...result, hash: await send(result.transaction, contracts.perp) } : result;
  }
  const path = name === 'close' ? '/orders/close' : '/tx/' + name;
  const body = name === 'close' ? { market, taker: address } : { ...args, from: address };
  const result = await request<{ transaction: UnsignedTx }>(api + path, body);
  return { ...result, hash: await send(result.transaction, contracts.perp) };
}

const protocolVersion = '2025-11-25';
const output = (msg: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const error = (id: unknown, code: number, message: string) => output({ id, error: { code, message } });
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
let initialized = false;
let ready = false;
// Serial dispatch also preserves wallet nonce order when the client pipelines signing requests.
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let msg: unknown;
  try { msg = JSON.parse(line); } catch { error(null, -32700, 'Parse error'); continue; }
  if (!record(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    error(null, -32600, 'Invalid request');
    continue;
  }
  const { id, method, params } = msg;
  if (id === undefined) {
    if (method === 'notifications/initialized') ready = initialized;
    continue;
  }
  if (typeof id !== 'number' && typeof id !== 'string') { error(null, -32600, 'Invalid request id'); continue; }
  if (method === 'initialize' && !initialized && record(params) && typeof params.protocolVersion === 'string') {
    initialized = true;
    output({ id, result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'perp2ai-local', version: '1.0.0' } } });
  } else if (method === 'ping') output({ id, result: {} });
  else if (!ready) error(id, -32600, 'Initialize the session first');
  else if (method === 'tools/list') output({ id, result: { tools } });
  else if (method === 'tools/call') {
    const selected = tools.find(t => record(params) && t.name === params.name);
    const args = record(params) ? params.arguments ?? {} : {};
    if (!selected || !record(args) || selected.inputSchema.required.some(k => !(k in args)) ||
        Object.keys(args).some(k => !Object.hasOwn(selected.inputSchema.properties, k))) {
      error(id, -32602, 'Unknown tool or invalid arguments');
      continue;
    }
    try {
      output({ id, result: { content: [{ type: 'text', text: JSON.stringify(await call(selected.name, args)) }] } });
    } catch (e) {
      output({ id, result: { isError: true, content: [{ type: 'text', text: (e as Error).message.split('\n')[0] }] } });
    }
  } else error(id, -32601, 'Method not found');
}
