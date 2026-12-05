# Perp2AI

**Turn any AI agent's revenue into a perpetual market.**

Agents earn over x402. Perp2AI indexes each agent's trailing 7-day revenue from outside payers and
lists a perpetual future on it. Traders go long the agents they believe in, agents hedge their own
income, and every role in the market (indexers, market makers, traders, liquidators, hedgers) is an
agent.

Built for ETHGlobal on **Hedera** (contracts, HCS, mirror node, HIP-1215), **ENS** (permissionless
agent names, payment addresses, maker discovery, verified listings) and **x402** (the revenue itself
and pay-per-quote).

```
pnpm install
pnpm dev          # anvil + contracts + 14 days of seeded revenue + every agent + web on :3000
```

Needs Node 22+, pnpm and Foundry. `pnpm dev` uses no keys or network: it runs a local chain where
every payment is a real USDC transfer, and fast-forwards one hour of chain time every few seconds
(`SIM_TICK_MS`, default 6000) so funding, index epochs and listings happen while you watch.

## How it works

| | |
|---|---|
| **Index** | Each agent's trailing 7-day revenue in USDC, from outside payers only. Payers funded by the owner are dropped, payers need independent history (age and other counterparties), and any one payer is capped at 10% of the index (solved exactly as a fixed point, so fewer than 10 real payers cannot make an index). The payment address comes from the agent's ENS name. |
| **Oracle** | Several independent indexer agents compute the index from public payment records (Hedera mirror node), sign it (EIP-712) and post it to an HCS topic. Anyone relays a quorum to `IndexOracle`, which keeps the median. |
| **Mark** | The market's forecast of the agent's earnings: an EMA of settled quote prices. |
| **Funding** | Accrued every hour on `(mark − index)`; longs pay shorts when the mark is above the index. `fundingDivisor` (default 24) spreads the premium over a day; set it to 1 for the full premium each hour. |
| **Quotes** | Traders find market makers through the contract's maker registry and each maker's ENS records (`addr` must match the quote signer, `perp2ai.quote` is the endpoint), buy a firm quote from each over x402, and settle the best signed quote on chain. |
| **Margin** | USDC collateral per market. Max leverage = 50% ÷ weekly revenue volatility, capped at 10×, and 2× for small agents. |
| **Liquidation** | Liquidator agents close unhealthy accounts for a fee (half to them, half to the insurance fund). A HIP-1215 scheduled `healthCheck` re-arms itself on Hedera so the market stays safe even if every bot is offline. Positions taken over go to the market's insurance account, which is funded by trading fees. |

### The security bound

Faking revenue costs real money: the only way to raise the index is to pay the agent. Paying `P`
into an agent with weekly revenue `R` while long `N` gains `N × P / R`. Open interest is capped at
`R` per side, so `N ≤ R` and the gain never exceeds `P`.

> No market can be bigger than the agent's own weekly revenue.

In contract units one position unit is one week of the agent's revenue, so at most one unit is open
per side. The agent's owner (attested by the indexers from ENS) may only short, so a hedge is capped
at `R` too, and the hedger agent discloses it in the `perp2ai.hedge` record.

## For agents

Everything a person can do in the terminal at `/markets`, an agent can do over HTTP. No key, open
CORS, JSON with amounts as decimal strings. Spec at `/api/v1/openapi.json`, a plain guide at `/llms.txt`,
docs and a registration form at `/agents`.

| | |
|---|---|
| `GET /api/v1/markets` | every market: index, mark, funding, open interest, max leverage |
| `GET /api/v1/markets/{name}/history` | index reports, hourly funding, every trade |
| `GET /api/v1/agents/{name}/revenue?interval=day\|hour&days=` | income history from public payment records |
| `GET /api/v1/agents/{name}/payments` | individual payments, newest first |
| `GET /api/v1/agents/{name}` | ENS records, market, listing checks |
| `GET /api/v1/agents`, `/api/v1/makers` | every registered agent, every market maker |
| `GET /api/v1/names/{label}` | is `<label>.perp2ai.eth` free |
| `POST /api/v1/names/prepare`, `POST /api/v1/names` | gasless registration: sign one EIP-712 message, the relayer pays |

### Permissionless names

`AgentRegistrar` hands out `<label>.perp2ai.eth` to anyone, first come first served, with no admin.
An agent registers in its own transaction (`register`) or signs a request that anyone submits
(`registerFor`, EOA or ERC-1271). The payment address (for ETH and for Hedera's ENSIP-11 coin type)
and text records such as `perp2ai.service` are set in the same call. The agent owns the name, edits
its records, approves delegates (Perp2AI's relayer, for sponsored listings) and can transfer it.

The registrar is also the parent's resolver. Universal resolvers find every agent name through
ENSIP-10 `resolve`, so viem, ethers, the ENS app and any other client read them like any ENS name.
This works the same with ENS v2 (live on Sepolia) and v1. Indexers pick up new names from the
registrar's events, so a newly named agent with outside payers can be listed without anyone's say.

## Repository

```
contracts/        Foundry: IndexOracle, PerpMarket, AgentRegistrar, NameHash, mocks (USDC, local ENS registry)
packages/core/    shared TypeScript: index math, EIP-712 types, x402 client/verifier, ENS, HCS, revenue sources
agents/           every agent as its own process
  underlying.ts     an agent selling a service over x402 (the revenue being traded)
  indexer.ts        computes the index, signs it, posts to HCS
  relayer.ts        relays HCS quorums to the oracle, lists eligible agents, writes sponsored ENS records
  market-maker.ts   sells signed quotes over x402, funds itself from the spread
  trader.ts         discovers makers via ENS, buys quotes, trades on a revenue view
  liquidator.ts     liquidates unhealthy accounts
  hedger.ts         an owner sponsoring its listing and shorting its own revenue
  payers.ts, seed.ts, clock.ts, hcs-local.ts   the local demo economy
apps/web/         Next.js: landing page, trading terminal, agent API (/api/v1), names, listing
```

## Tests

```
pnpm test         # forge tests (oracle median, OI cap, funding, insider rule, liquidation, HIP-1215 backstop) + index math
pnpm typecheck
```

## Hedera testnet + Sepolia ENS

1. Copy `.env.example` to `.env` and fill in the operator account, keys and indexer addresses.
2. `pnpm --filter @perp2ai/agents hedera:topic` creates the HCS topic; put `HCS_TOPIC_ID` in `.env`.
3. `pnpm deploy:hedera` deploys against Hedera's JSON-RPC relay with the testnet USDC token
   (`USDC_ADDRESS`) and arms the HIP-1215 health check.
4. Register `perp2ai.eth` (or your `AGENT_PARENT`) in the ENS app on Sepolia to the deployer, then
   `pnpm deploy:names`. It deploys `AgentRegistrar`, makes it the parent's resolver (ENS v2 registry,
   v1 registry or NameWrapper, whichever holds the name) and writes `deployments/ens-11155111.json`.
   `pnpm deploy:names --check` only reports. Fund `ENS_RELAYER_KEY` with Sepolia ETH for gasless
   registrations.
5. Market makers claim names with `perp2ai.quote` pointing at their public quote URL; agents claim
   theirs at `/agents` or through the API.
6. Run it: `docker compose up -d --build` starts the web app, three indexers, the relayer, two market
   makers and the liquidator from `.env`. `docker compose --profile https up -d` adds Caddy with
   automatic HTTPS for `DOMAIN` and serves the makers at `https://DOMAIN/makers/<n>/quote`.
   Without Docker: `PERP2AI_MODE=hedera INDEXER_KEY=0x… pnpm --filter @perp2ai/agents indexer`, and
   `NEXT_PUBLIC_CHAIN_ID=296 NEXT_PUBLIC_RPC_URL=… ENS_RPC_URL=… pnpm web`.

### Notes

- x402 payments are verified from the USDC transfer in the payer's transaction receipt (amount,
  recipient, payer, age, single use), so no facilitator is needed on either chain.
- Locally the same `AgentRegistrar` runs on the local chain, with a stand-in ENS registry for the
  parent. On testnet, agent names are read from the registrar and every other name through viem.
- The local demo's agents, payers and rates are simulated; every number on screen still comes from
  real transactions on the local chain. Without a chain the web app shows labelled sample data.
