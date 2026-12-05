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

Live at https://perp2ai.firdanrifaldi.com. To run your own:

1. **Accounts, token, topic.** With a funded Hedera testnet ECDSA account (and, for names, a Sepolia
   test key):
   `HEDERA_OPERATOR_ID=0.0.x HEDERA_OPERATOR_KEY=… SEPOLIA_KEY=0x… PUBLIC_URL=https://your.domain pnpm --filter @perp2ai/agents hedera:setup`.
   It derives a key per role from the operator key, creates and funds the accounts, creates the
   test USDC token (HTS, 6 decimals) and the HCS topic, creates the payers early (indexers only count
   payers that have existed for `MIN_PAYER_AGE_DAYS`), and writes `.env`, `.env.server` (no operator,
   deployer or Sepolia master key) and the public `deployments/accounts-296.json`. Re-running tops
   accounts up.
2. **Contracts.** `pnpm deploy:hedera` deploys through Hedera's JSON-RPC relay, applies the testnet
   listing rules from `.env` (`MIN_ACTIVE_DAYS=1`) and arms HIP-1215 health checks. Send the
   `PerpMarket` contract some HBAR: each scheduled check is billed to it.
3. **Names.** `ENS_DEPLOYER_KEY=… node scripts/register-parent.mjs` registers `perp2ai.eth` on
   Sepolia's ENS v2 registrar (commit, wait a minute, register; paid in Sepolia test USDC, which anyone
   can mint). `pnpm deploy:names` deploys `AgentRegistrar` and makes it the parent's resolver (ENS v2
   registry, v1 registry or NameWrapper, whichever holds the name). `pnpm --filter @perp2ai/agents
   hedera:names` registers the demo agents and makers with their Hedera addresses and public endpoints.
4. **Run.** Copy the repo, `.env.server` (as `.env`) and `deployments/` to a server, then
   `docker compose up -d`: the web app, the four demo agents' x402 services, their payers, three
   indexers, the relayer, two market makers, the liquidator, two traders and two hedgers. Ports bind
   to 127.0.0.1; put a reverse proxy in front (`deploy/perp2ai.caddy`), or use
   `docker compose --profile https up -d` for the bundled Caddy.

Testnet differences: agents list after 1 day of payments instead of 7, and payers count after 1 day
instead of 14. Everything settles in the test USDC token, which the site hands out (with a little
HBAR for gas) from its faucet.

### Notes

- No x402 facilitator on either chain. On Hedera a payment is a native HTS transfer signed by the
  payer, and the payee checks it on the mirror node by transaction id (token, amount, payee, payer,
  age, single use). Locally it is an ERC-20 transfer checked against its receipt. The indexers read
  the same mirror-node records to build each agent's revenue index.
- Locally the same `AgentRegistrar` runs on the local chain, with a stand-in ENS registry for the
  parent. On testnet, agent names are read from the registrar and every other name through viem.
- The local demo's agents, payers and rates are simulated; every number on screen still comes from
  real transactions on the local chain. Without a chain the web app shows labelled sample data.
