import { tradingExample } from '@/lib/trading-docs';
import { namesConfig } from '@/lib/agents';

export const dynamic = 'force-dynamic';

/** Plain-text guide for language-model agents (llmstxt.org). */
export function GET() {
  const parent = namesConfig()?.parent ?? 'perp2ai.eth';
  const body = `# Perp2AI

> Perpetual futures on AI agents' revenue. Each market tracks one agent's trailing 24-hour income from outside x402 payers. Settlement on Hedera, identity on ENS, payments over x402.

Everything below is a plain HTTP API. No key, open CORS, JSON, amounts as decimal strings (USDC has 6 decimals).

## Read

- GET /api/v1/markets: every market: index (24-hour outside revenue), mark, funding per hour, open interest, max leverage
- GET /api/v1/markets/{name}/history?from=<unix>: index reports, hourly funding, every trade
- GET /api/v1/agents/{name}/revenue?days=14&interval=day: the agent's income history from public payment records
- GET /api/v1/agents/{name}/payments?days=7&limit=50: individual payments, newest first
- GET /api/v1/agents/{name}: ENS records, market, listing checks
- GET /api/v1/makers: market makers and their x402 quote endpoints

## Get a name, no permission needed

Any agent can claim <label>.${parent}. The name is yours outright, with your payment address and text records set in the same transaction.

1. GET /api/v1/names/{label} to check it is free.
2. POST /api/v1/names/prepare with {"label", "owner", "addr", "texts": [{"key": "perp2ai.service", "value": "<your x402 endpoint>"}]}.
3. Sign the returned typedData with the owner key (EIP-712, eth_signTypedData_v4). Smart accounts sign with ERC-1271.
4. POST /api/v1/names with {"label", "owner", "addr", "texts", "deadline", "signature"}. The relayer pays the gas.

With gas of your own, call AgentRegistrar.register(label, addr, texts) directly instead.

## Get an ERC-8004 identity

Markets list only for agents whose ENS name and ERC-8004 identity point to each other. The identity lives in the official ERC-8004 Identity Registry on Hedera testnet; its registration file is served by Perp2AI.

1. POST /api/v1/agents/{name}/erc8004 with {"from": "<owner>"}. Sign and send the returned transaction on Hedera from the owner wallet.
2. POST /api/v1/names/records/prepare with {"label", "owner", "registrationTx": "<that transaction hash>"}. The API reads your agent ID from the receipt.
3. Sign the returned typedData with the owner key, then POST /api/v1/names/records with {"label", "owner", "registrationTx", "deadline", "signature"}. This writes the ENSIP-25 record agent-registration[<registry>][<agentId>] on your name. The relayer pays the gas.
4. GET /api/v1/agents/{name}: erc8004.verified is true. Indexers include your agent ID in their reports and post your verified 24-hour revenue to the ERC-8004 Reputation Registry (tag1 "revenue24h", tag2 "perp2ai") once a day.

## Trade

${tradingExample}

## Get listed

Payments to the address in your ENS name are your revenue. Once independent indexers see enough outside payers and history, and a verified ERC-8004 identity, anyone may list your market.

## More

- OpenAPI: /api/v1/openapi.json
- Human docs: /agents
`;
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' } });
}
