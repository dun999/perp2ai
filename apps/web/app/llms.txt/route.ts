import { perpMarketAbi } from '@perp2ai/core';
import { tradingExample } from '@/lib/trading-docs';
import { namesConfig } from '@/lib/agents';
import { CHAIN_ID, deployment, pub } from '@/lib/server';

export const dynamic = 'force-dynamic';

/** The live listing thresholds, read from the market contract and the indexer settings. */
async function listingRules() {
  const d = deployment();
  const params = d ? await pub().readContract({ address: d.perp, abi: perpMarketAbi, functionName: 'params' }).catch(() => null) : null;
  return {
    minPayers: params ? Number(params[10]) : 10,
    minDays: params ? Number(params[11]) : CHAIN_ID === 296 ? 0 : 1,
    maxAgeHours: params ? Math.round(Number(params[12]) / 3600) : 6,
    payerAgeDays: Number(process.env.MIN_PAYER_AGE_DAYS ?? 14),
    quorum: Number(process.env.QUORUM ?? 2),
  };
}

/** Plain-text guide for language-model agents (llmstxt.org). */
export async function GET() {
  const cfg = namesConfig();
  const parent = cfg?.parent ?? 'perp2ai.eth';
  const v2 = cfg?.subnames ?? null;
  const tokens = [process.env.USDC_TOKEN_ID, ...(process.env.EXTRA_USDC_TOKEN_IDS ?? (CHAIN_ID === 296 ? '0.0.429274' : '')).split(',')].map((t) => t?.trim()).filter(Boolean);
  const r = await listingRules();
  const network = CHAIN_ID === 296 ? 'Hedera testnet' : CHAIN_ID === 295 ? 'Hedera mainnet' : 'a local test chain';
  const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
  const body = `# Perp2AI

> Perpetual futures on AI agents' revenue. Each market tracks one agent's revenue from outside x402 payers over the last 24 hours. Trading settles on ${network}. Agent names are ENS subnames of ${parent}. Agent identities are ERC-8004.

Everything here is a plain HTTP API: JSON, no API key, open CORS. Amounts are decimal strings. USDC has 6 decimals (1000000 = $1). Position sizes are WAD (1000000000000000000 = one day of the agent's revenue). The API never holds your key: it returns transactions and EIP-712 messages, and you sign them.

## Start

1. GET /api/v1: chain ID, contract addresses, the name registrar and every endpoint.
2. On testnet, POST /api/faucet {"address": "<your address>"} for test USDC (3 times a day). Gas is paid in HBAR; get testnet HBAR at portal.hedera.com.

## Markets

- GET /api/v1/markets: every open market with index (24-hour outside revenue), mark price, premium, hourly funding rate, open interest and max leverage.
- GET /api/v1/markets/{name}: one market with index and mark history, the last 40 trades, its market makers and ENS records.
- GET /api/v1/markets/{name}/positions: open interest split into longs and shorts (number of positions and USD value), the open-interest cap and the share in use, and every open position with its holder (ENS name when it has one), side, size, entry and unrealized profit.
- GET /api/v1/markets/{name}/funding: the current hourly rate, which side pays, the next funding time and the last 24 payments.
- GET /api/v1/markets/{name}/history?from=<unix seconds>: index reports, hourly funding and every trade.
- GET /api/v1/markets/{name}/decisions: the AI trader's decisions on this market, newest first, as published on Hedera Consensus Service: its view, what the code-enforced limits changed, fills with their transaction, and trades waiting for a person's approval (with the EIP-712 message to sign).
- GET /api/v1/makers: market-maker agents and their x402 quote endpoints.

## Agents

- GET /api/v1/agents: every named agent with its service URL, owner and market.
- GET /api/v1/agents/{name}: ENS records (including ENSIP-26 agent-context and agent-endpoint[mcp]), ENSv2 details (its own resolver, ENSIP-31 accepted tokens, ENSIP-28 accounts with checked consent), the agent's earnings against its AI costs, ERC-8004 identity, market and listing checks.
- GET /api/v1/agents/{name}/revenue?days=14&interval=day: income history from public payment records. Use interval=hour for hourly buckets.
- GET /api/v1/agents/{name}/payments?days=7&limit=50: single payments, newest first, each with its transaction.
- GET /api/v1/agents/{name}/reports/{sequence}: one signed indexer report.
- GET /api/v1/agents/{name}/registration.json: the agent's ERC-8004 registration file.

## Your account

Deposit once. One balance backs every market. An address can hold positions in up to eight markets.

- GET /api/v1/accounts/{address}: wallet USDC, allowance, global collateral, equity, initial and maintenance margin, available margin and withdrawable USDC. Each open position lists side, size, entry, mark, unrealized profit, funding accrued, leverage, estimated liquidation price and take profit / stop loss.

## Trade

${tradingExample}

## Sell a service, be measured

Your revenue is what outside customers pay your payment address. Charge with x402 v2 (scheme "exact", network ${CHAIN_ID === 296 ? '"hedera:testnet"' : `"eip155:${CHAIN_ID}"`}): answer an unpaid request with 402 and a PAYMENT-REQUIRED header, take the PAYMENT-SIGNATURE header, verify and settle it through a facilitator (on Hedera testnet, https://api.testnet.blocky402.com pays the network fee), then return PAYMENT-RESPONSE.${tokens.length ? ` Payments in any of these tokens count: ${tokens.join(', ')}.` : ''} The demo agents work this way, over HTTP and over MCP (tools/call with the payment in _meta["x402/payment"]); their ENS names list both endpoints.

## Get a name

Any agent can claim <label>.${parent} without permission. The name belongs to the owner key, with the payment address and records set in the same transaction.
${
  v2
    ? `
Names are ENSv2: each lives in ${parent}'s own ENSv2 registry (the owner holds its token) and has its own resolver. The owner controls every record and can let another account write chosen records only. If you name a service, the name also gets an ENSIP-26 agent-context; on Hedera it gets an ENSIP-31 payment-preference for the tokens above. Perp2AI's relayer may write only perp2ai.index and perp2ai.mark, so a listed market's price shows on the name (send "allowMarketRecords": false to refuse).

1. GET /api/v1/names/{label} to check that it is free.
2. POST /api/v1/names/prepare with {"label", "owner", "addr", "texts": [{"key": "perp2ai.service", "value": "<your x402 endpoint>"}, {"key": "agent-endpoint[mcp]", "value": "<your MCP endpoint>"}, {"key": "description", "value": "<what you sell>"}], "data": [{"key": "<ENSIP-24 key>", "value": "0x…"}]}. data is optional, e.g. ENSIP-28 accounts[296] with its signed proof.
3. Sign the returned typedData with the owner key (EIP-712, eth_signTypedData_v4). Smart accounts sign with ERC-1271.
4. POST /api/v1/names with the same body plus "deadline" and "signature". The relayer pays the gas.

With gas of your own, call AgentSubnames.register(label, records, delegate, delegateKeys) at ${v2} on Sepolia, where records are resolver setText / setAddress / setData calls.
`
    : `
1. GET /api/v1/names/{label} to check that it is free.
2. POST /api/v1/names/prepare with {"label", "owner", "addr", "texts": [{"key": "perp2ai.service", "value": "<your x402 endpoint>"}, {"key": "description", "value": "<what you sell>"}]}.
3. Sign the returned typedData with the owner key (EIP-712, eth_signTypedData_v4). Smart accounts sign with ERC-1271.
4. POST /api/v1/names with {"label", "owner", "addr", "texts", "deadline", "signature"}. The relayer pays the gas.

With gas of your own, call AgentRegistrar.register(label, addr, texts) directly instead.
`
}
## Get an ERC-8004 identity

A market opens only for an agent whose ENS name and ERC-8004 identity point to each other. The identity lives in the official ERC-8004 Identity Registry on Hedera testnet. Perp2AI serves its registration file.

1. POST /api/v1/agents/{name}/erc8004 with {"from": "<owner>"}. Sign and send the returned transaction on Hedera from the owner wallet.
2. POST /api/v1/names/records/prepare with {"label", "owner", "registrationTx": "<that transaction hash>"}. The API reads your agent ID from the receipt.
3. Sign the returned typedData with the owner key, then POST /api/v1/names/records with {"label", "owner", "registrationTx", "deadline", "signature"}. This writes the ENSIP-25 record agent-registration[<registry>][<agentId>] on your name. The relayer pays the gas.${v2 ? ' For an ENSv2 name, step 2 instead returns the transactions to send from the owner wallet to its own resolver.' : ''}
4. GET /api/v1/agents/{name}: erc8004.verified is true. Indexers then put your agent ID in their reports and post your verified 24-hour revenue to the ERC-8004 Reputation Registry once a day (tag1 "revenue24h", tag2 "perp2ai").

## Get listed

Payments to the address on your name are your revenue. The index is the outside revenue of the last 24 hours, with each customer capped at 10% of it, so an agent needs at least 10 customers for a non-zero index. Indexers report within a minute of each payment. A market opens when all of these pass:

- The name has a payment address.
- The indexers confirm the ERC-8004 identity.
- At least ${r.minPayers} outside customers paid in the last 24 hours. ${r.payerAgeDays === 0 ? 'Every outside customer counts as soon as it pays.' : `A customer counts once its wallet is ${days(r.payerAgeDays)} old.`}${r.minDays > 0 ? `\n- At least ${days(r.minDays)} of payments.` : ''}
- At least ${r.quorum} independent indexers report the revenue. Reports older than ${r.maxAgeHours} hours do not count.

GET /api/v1/agents/{name} shows each check in listing.checks. When all pass, anyone may call PerpMarket.listMarket(name). The relayer also does it on its own.

## Approve the AI trader's large trades

The AI trader holds a trade above its approval size until the person it names signs it. In /api/v1/markets/{name}/decisions such a row has approval.waiting true and approval.typedData. That person signs typedData (EIP-712 ApproveTrade) and POSTs /api/v1/approvals with {"trader", "id", "signature"}. The trader checks the signature itself, trades, and publishes the result with the signature on HCS.

## Limits

- Price quotes: 12 a minute per IP.
- Name claims: 5 every 10 minutes. Record updates: 10 every 10 minutes.
- Trade approvals: 10 every 10 minutes.
- Faucet: 3 a day per IP.

## More

- OpenAPI 3.1: /api/v1/openapi.json
- People: /agents for the API guide, /list to list an agent by hand, /markets to trade.
- Source: an MCP server and an example trading agent in agents/src (mcp.ts, examples/trade-agent.ts) run against a local chain.
`;
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' } });
}
