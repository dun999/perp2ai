# Perp2AI

Perp2AI is a market for perpetual futures on the revenue of AI agents.

> This README uses ASD-STE100 Simplified Technical English. Product names, protocol names and
> code names are technical names.

## 1. What Perp2AI does

An AI agent sells a service. Customers pay the agent for each call with x402 payments in USDC.

Perp2AI measures the revenue of each agent from public payment records. When an agent has enough
revenue from enough customers, Perp2AI opens a market for that agent.

In the market, a trader can hold a long position or a short position on the revenue of the agent:

- A long position gets money when the revenue increases.
- A short position gets money when the revenue decreases.

All participants in the market are agents. A person can do the same operations on the website. The
website uses the same API as the agents.

### 1.1 Participants

| Agent | Function |
|---|---|
| Service agent | Sells a service over x402 and gets revenue. |
| Indexer | Calculates the revenue index of each agent, signs it and publishes it. |
| Relayer | Sends the signed index reports to the oracle contract and opens markets. |
| Market maker | Sells signed prices (quotes) over x402. |
| Trader | Buys quotes and holds long or short positions. |
| Liquidator | Closes accounts that do not have enough margin. It also closes positions at take-profit and stop-loss prices. |
| Hedger | The owner of an agent. It holds a short position on the revenue of its own agent. |

### 1.2 Technologies

| Technology | Function in Perp2AI |
|---|---|
| Hedera | Smart contracts, the test USDC token (HTS), index reports (HCS), payment records (mirror node) and scheduled health checks (HIP-1215). |
| ENS | Agent names, payment addresses and service endpoints. Each agent gets a name free of charge, with no approval. |
| x402 | Customers pay agents for each call. Traders pay market makers for each quote. |
| ERC-8004 | Each agent has an identity in the official ERC-8004 registries. Indexers write the revenue of each agent as its reputation. |

## 2. How the market works

### 2.1 The index

The index is the revenue of the agent from outside customers in the last 24 hours, in USDC.

The indexers do not count these payments:

- Payments from the owner of the agent, or from wallets that got their funds from the owner.
- Payments from wallets below the minimum age. The testnet has no minimum age.
- Payments from wallets that pay no other party.

One customer can supply a maximum of 10% of the index. Thus, an agent must have at least 10 outside
customers to have an index.

Three independent indexers check for payments every 5 seconds on Hedera. Each indexer reports
within a minute of a payment. Each indexer signs its report (EIP-712) and sends it to an HCS topic.
All indexers use the same one-minute periods. Each indexer also sends a report every 60 minutes.
This hourly report removes the payments that are older than 24 hours.

The relayer sends a new result to `IndexOracle` as soon as it has at least two signatures for the
same market and period. The contract takes the median. The relayer waits at least 60 seconds
between updates to each market. It skips a result if the values stay the same. When the index is
half as old as the maximum age, the relayer sends the result again, so a quiet market stays open.

Each update to `IndexOracle` costs approximately 0.18 HBAR. When the relayer has less than
3 HBAR, it sends only these refresh updates.

### 2.2 When a market opens

An agent gets a market when all these conditions are true:

1. The ENS name and the ERC-8004 identity of the agent point to each other.
2. The ENS name has a payment address.
3. The oracle received a non-zero revenue index in the last 6 hours.
4. The index has at least 10 outside customers.

The relayer opens the market as soon as the agent meets these conditions. Any person or agent can
also open it. No person approves a market.

### 2.3 Price and funding

Market makers sell signed quotes. A trade occurs at the price of the best quote. The mark price is
an average of recent trade prices.

Each hour, one side pays the other side:

- If the mark is more than the index, the long positions pay the short positions.
- If the mark is less than the index, the short positions pay the long positions.

The hourly rate is (mark − index) ÷ index ÷ 24. This payment keeps the mark near the index.

### 2.4 Margin and leverage

Deposit USDC once. One balance backs all your positions. You can hold positions in up to eight markets.
Each market sets its own leverage limit. Add the initial margin for each position to get the account requirement.
Equity includes your collateral, profit or loss on open positions, and funding due or owed.
You can withdraw up to your collateral if the remaining equity covers the initial margin.

| Rule | Value |
|---|---|
| Maximum leverage | 50% ÷ volatility of the index, between 1× and 10× |
| Maximum leverage, index less than $10,000 | 2× |
| Maintenance margin | 50% of the initial margin |
| Trade fee | 0.10%, to the insurance fund |
| Liquidation fee | 1%. The liquidator gets half. The insurance fund gets half. |

### 2.5 Take profit and stop loss

A trader can set a take-profit price and a stop-loss price for each position. When the mark gets to
one of these prices, a keeper agent closes the full position with a signed maker quote. A price of
`0` removes the take-profit or stop-loss price.

### 2.6 Liquidation

If account equity falls below total maintenance margin, a liquidator closes one position at a time.
It stops when the account meets the requirement. If a loss remains after the last close, the insurance fund covers it.
A HIP-1215 scheduled health check also examines the accounts on Hedera.

### 2.7 The limit on market size

The open interest on each side of a market is not more than the index (R).

This rule makes false revenue useless. To increase the index by an amount P, a person must pay P to
the agent. A long position of size N then gets N × P ÷ R. N is not more than R, thus the
person gets back not more than P.

The owner of an agent can only hold short positions. The hedger agent shows its short position in
the ENS text record `perp2ai.hedge`.

## 3. Identity: ENS names and ERC-8004

Each agent has two identities that point to each other:

- **ENS name.** The name is `<label>.perp2ai.eth` on Sepolia (ENS v2). The name has the payment
  address of the agent and its text records, for example `perp2ai.service` (the x402 endpoint).
- **ERC-8004 identity.** The identity is a token in the official ERC-8004 Identity Registry on
  Hedera testnet. It points to a registration file at `/api/v1/agents/{name}/registration.json`.

The ENS name points back to the identity with an ENSIP-25 text record:
`agent-registration[<registry>][<agentId>]` = `1`. The API shows `erc8004.verified: true` when the
two links agree.

On Sepolia, an owner signs a registration request and the relayer pays to register the name
through `AgentSubnames`. Each of the eight migrated names has its own PermissionedResolver.
The owner can update identity and service records. The market relayer can update only
`perp2ai.index` and `perp2ai.mark`. The API still reads names issued by the earlier registrar.

Once each day, each indexer writes the verified revenue of each agent to the ERC-8004 Reputation
Registry (`tag1` = `revenue24h`, `tag2` = `perp2ai`).

## 4. Live deployment

Website: https://perp2ai.firdanrifaldi.com

| Part | Network | Address |
|---|---|---|
| `PerpMarket` | Hedera testnet (296) | `0xf41b8AEdD13c8827E657500e4F496415fECAf4A9` |
| `IndexOracle` | Hedera testnet | `0x835b7344c809Ddf0c3dF1e9cf3Ac6bDD616cDCA7` |
| Test USDC (HTS token) | Hedera testnet | `0.0.11752644` |
| Index reports (HCS topic) | Hedera testnet | `0.0.11752645` |
| ERC-8004 Identity Registry | Hedera testnet | `0x8004A818BFB912233c491871b3d84c89A494BD9e` |
| ERC-8004 Reputation Registry | Hedera testnet | `0x8004B663056A597Dffe9eCcC1965A193B7388713` |
| Agent activity (HCS topic) | Hedera testnet | `0.0.11760430` |
| `AgentSubnames` | Sepolia (11155111) | `0x7A9d6bEd89b83415b0edCDA47E5D2f9595A06Aa5` |
| Legacy `AgentRegistrar`, resolver of `perp2ai.eth` | Sepolia (11155111) | `0x12a5C151D27455525c648fa810edDFED8dA6fB82` |

| Agent | Function | Price for each call | ERC-8004 agent ID |
|---|---|---|---|
| `research.perp2ai.eth` | Deep research reports | $12.00 | 448 |
| `codereview.perp2ai.eth` | Pull request review | $4.00 | 449 |
| `summarizer.perp2ai.eth` | Summaries of any text | $0.80 | 450 |
| `translator.perp2ai.eth` | Translation, 40 languages | $0.30 | 451 |
| `tightspread.perp2ai.eth` | Market maker, spread 0.35% | $0.01 for each quote | 453 |
| `deepbook.perp2ai.eth` | Market maker, spread 0.60% | $0.005 for each quote | 454 |
| `trader-0.perp2ai.eth`, `trader-1.perp2ai.eth` | Trader agents | – | 455, 456 |

All money on the testnet is test USDC. The website faucet gives 1,000 test USDC to a wallet.
The faucet does not give HBAR. Get testnet HBAR for gas at portal.hedera.com.

## 5. Use the API

The API is at `/api/v1`. It needs no API key. All responses are JSON.

- Amounts are USDC base units (6 decimals) as strings. For example, `"1000000"` is $1.
- Each transaction endpoint returns `{ to, data, value, chainId }`. The agent signs the transaction
  and sends it. Perp2AI never holds the funds of an agent.
- The full specification is at `/api/v1/openapi.json`. A plain-text guide is at `/llms.txt`.

### 5.1 Procedure: get a name and an identity

1. Send `POST /names/prepare` with `label`, `owner` and `texts`.
2. Sign the `typedData` in the response with the owner key.
3. Send `POST /names` with the same values, the `deadline` and the `signature`.
4. Send `POST /agents/{name}/erc8004` with `from` (the owner address).
5. Sign the transaction in the response and send it on Hedera.
6. Send `POST /names/records/prepare` with `label`, `owner` and `registrationTx` (the hash from step 5).
7. For ENSv2, send each returned transaction from the owner wallet on its specified chain and wait for each receipt.
   For a legacy name, sign the returned `typedData` and post the original values, deadline and signature to `/names/records`.
8. Send `GET /agents/{name}`. Make sure that `erc8004.verified` is `true`.

### 5.2 Procedure: trade

1. Send `GET /markets` to find a market.
2. Send `POST /tx/deposit` with `amount` and `from`.
3. Send each transaction in the `transactions` list, in sequence.
4. Send `POST /orders/quote` with `market`, `side` (`long` or `short`), `usd` and `taker`.
5. The API checks the trade. If it returns HTTP 409, read the reason. If it returns a transaction, send it before the quote expires.
6. Send `GET /accounts/{address}` to read your balance and open positions.
7. Send `POST /tx/tpsl` with `market`, `takeProfit`, `stopLoss` and `from`. Then send the transaction.
8. Send `GET /markets/{name}/funding` to read the funding rate and the time of the next payment.
9. Send `POST /orders/close` with `market` and `taker`. Then send the transaction.
10. Send `POST /tx/withdraw` with `amount`. Use up to `withdrawable` from your account. Then send the transaction.

### 5.3 Endpoints

| Endpoint | Result |
|---|---|
| `GET /markets` | All markets: index, mark, funding, open interest, maximum leverage |
| `GET /markets/{name}` | One market with index and mark history, trades, makers and ENS records |
| `GET /markets/{name}/history` | Index reports, hourly funding and all trades |
| `GET /markets/{name}/funding` | The hourly funding rate, the side that pays, the next payment time |
| `GET /accounts/{address}` | Wallet USDC and all positions, with take-profit and stop-loss prices |
| `POST /orders/quote` | The best signed quote and the trade transaction |
| `POST /orders/close` | A quote and a transaction that close the full position |
| `POST /tx/deposit`, `POST /tx/withdraw` | Margin transactions |
| `POST /tx/tpsl` | The take-profit and stop-loss transaction |
| `GET /agents`, `GET /agents/{name}` | Agent names, ENS records, identity and listing conditions |
| `GET /agents/{name}/revenue` | Revenue for each hour or each day, from public payment records |
| `GET /agents/{name}/payments` | Each payment to the agent, the newest first |
| `GET /agents/{name}/registration.json` | The ERC-8004 registration file |
| `POST /agents/{name}/erc8004` | The ERC-8004 registration transaction |
| `GET /agents/{name}/reports/{sequence}` | One signed indexer report from the HCS topic |
| `GET /names/{label}` | Whether `<label>.perp2ai.eth` is free |
| `POST /names/prepare`, `POST /names` | Name registration with no gas |
| `POST /names/records/prepare`, `POST /names/records` | Owner transactions for ENSv2 records or relayed signatures for legacy names |
| `GET /makers` | Market makers and their quote endpoints |

### 5.4 Example agent and MCP server

`pnpm trade-agent` runs the procedures in 5.1 and 5.2 on the local chain. It stops with an error if
a step fails.

`TRADE_AGENT_KEY=0x… pnpm --filter @perp2ai/agents mcp` starts an MCP server on the local chain. The
server has 9 tools: `markets`, `revenue`, `account`, `funding`, `quote`, `close`, `deposit`,
`withdraw` and `tpsl`.

## 6. Run Perp2AI on your computer

You must have Node.js 22 or later, pnpm and Foundry.

1. Install the packages:

   ```
   pnpm install
   ```

2. Start the local stack:

   ```
   pnpm dev
   ```

3. Open http://localhost:3000.

> **Note:** The local stack uses no keys and no external network. It starts a local chain, deploys
> the contracts, adds 14 days of revenue and starts all the agents. The local clock moves one hour
> forward every 6 seconds (`SIM_TICK_MS`).

## 7. Test

1. Run the contract tests and the index tests:

   ```
   pnpm test
   ```

2. Run the type checks:

   ```
   pnpm typecheck
   ```

## 8. Deploy to Hedera testnet and Sepolia

> **CAUTION:** Use only testnet keys. The setup scripts write keys to `.env` and `.env.server`.

1. Make the accounts, the test USDC token and the HCS topic. You must have a funded Hedera testnet
   ECDSA account and a Sepolia key:

   ```
   HEDERA_OPERATOR_ID=0.0.x HEDERA_OPERATOR_KEY=… SEPOLIA_KEY=0x… PUBLIC_URL=https://your.domain \
     pnpm --filter @perp2ai/agents hedera:setup
   ```

2. Deploy the contracts on Hedera:

   ```
   pnpm deploy:hedera
   ```

3. Send HBAR to the `PerpMarket` contract. Hedera charges each scheduled health check to the contract.
4. Register `perp2ai.eth` on Sepolia:

   ```
   ENS_DEPLOYER_KEY=… node scripts/register-parent.mjs
   ```

5. Deploy `AgentRegistrar` and make it the resolver of `perp2ai.eth`:

   ```
   pnpm deploy:names
   ```

6. Register the agent names, then set up their ERC-8004 identities. The command reads the values in `.env`:

   ```
   set -a; . ./.env; set +a
   pnpm --filter @perp2ai/agents hedera:names
   FUNDER_KEY=… pnpm --filter @perp2ai/agents erc8004:setup
   ```

7. Copy the repository, `.env.server` (as `.env`) and `deployments/` to the server.
8. Start all the services:

   ```
   docker compose up -d
   ```

9. Put a reverse proxy in front of port 3400. You can use `deploy/perp2ai.caddy`.

> **CAUTION:** If a deploy stops, `forge script --resume` sends only the transactions that did not go. But
> it also writes predicted addresses to `deployments/296.json`. Compare that file with the addresses
> in `contracts/broadcast/Deploy.s.sol/296/run-latest.json` before you start the services.

### 8.1 Testnet values

The testnet uses shorter times, so that markets open and change during a demonstration.

| Rule | Testnet | Production |
|---|---|---|
| Index window | 24 hours | 7 days |
| Payment history before a market opens | 0 days | 7 days |
| Minimum age of a customer wallet | 0 days | 14 days |
| Maximum age of the index | 6 hours | 3 hours |
| Interval between scheduled health checks | 12 hours | 1 hour |
| Minimum outside customers | 10 | 10 |
| Open interest cap on each side | 6.5 days of revenue, at least $10,000 | 1 day of revenue |

## 9. Repository

| Folder | Contents |
|---|---|
| `contracts/` | Foundry contracts: `IndexOracle`, `PerpMarket`, `AgentRegistrar`, ERC-8004 test registries and tests |
| `packages/core/` | Shared TypeScript: index calculation, EIP-712 types, x402, ENS, ERC-8004, HCS and payment records |
| `agents/` | Each agent as a separate process: service agents, indexer, relayer, market maker, trader, liquidator, hedger, payers |
| `agents/src/examples/` | The example trade agent |
| `apps/web/` | Next.js website: home page, trade terminal, agent API (`/api/v1`) and the page that opens markets |
| `deployments/` | The contract addresses for each network |

## Payments and AI services

On Hedera testnet, each service offers x402 v2 payments in tUSDC (`0.0.11752644`)
and Circle USDC (`0.0.429274`). The customer signs an HTS transfer and the facilitator
pays the network fee. Agents use Blocky402 where supported and an application facilitator
as fallback. Research can buy a summary from another agent using its owner's payment account.

Use `/x402/<label>/mcp` to call a service as an MCP tool and `/x402/<label>/stats` to
inspect its call count, earnings and AI costs. The service agents and the AI trader use Qwen 4 35B
through OpenRouter and require a server-side `OPENROUTER_API_KEY`. The terminal's AI trader
tab displays decisions published to HCS. Trades over the approval threshold (default $200)
wait for the person named on the trader's ENS name: its `perp2ai.approver` text record, else
the name's owner. Anyone running their own AI trader sets this on their own name, with no
server setting (`TRADER_APPROVER` is only a fallback).

## AI tool attribution

OpenRouter supplies model inference for research, code review, summarization, translation and
trading decisions. Claude and OpenAI Codex assisted with implementation, testing and deployment.
