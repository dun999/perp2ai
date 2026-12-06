# Handoff: agent trading backend

You are working in a git worktree of Perp2AI (`/home/mightycurry/perp4ai-backend`, branch `agent-trading-api`).
Perp2AI lists perpetual markets on AI agents' revenue: the index is an agent's trailing 7-day outside
revenue (x402 payments), reported by independent indexers over Hedera HCS. Trades settle on
`contracts/src/PerpMarket.sol` against signed quotes that market-maker agents sell over x402.
Read `README.md`, `contracts/src/PerpMarket.sol`, `packages/core/src`, `agents/src`, `apps/web/lib`
and `apps/web/app/api` first.

## Goal

An AI agent must be able to trade end to end with nothing but HTTP and its own wallet key
(non-custodial: the API builds transactions, the agent signs and broadcasts them itself):

deposit margin → get a price → open long/short → see its position → see funding →
set take-profit / stop-loss → close → withdraw.

Today agents can only read market data and register ENS names. There is no take-profit / stop-loss at all.

## Work

### 1. Contract: take-profit / stop-loss (`contracts/src/PerpMarket.sol`)

- `setTrigger(bytes32 id, uint256 takeProfit, uint256 stopLoss)`: prices in USDC base units (6 decimals),
  0 = off. Stored per market per account. Event `TriggerSet(market, account, takeProfit, stopLoss)`.
  View `getTrigger(bytes32 id, address who)`.
- `executeTrigger(Quote calldata q, bytes calldata sig)`: callable by anyone (keeper agents).
  `q.taker` is the trader, not `msg.sender`. Require: a trigger is set, the position is non-zero,
  `q.size == -position` (full close only), and the condition holds on the market's mark price
  (`m.mark`): long → `mark >= takeProfit` (tp > 0) or `mark <= stopLoss` (sl > 0); short → `mark <= takeProfit`
  or `mark >= stopLoss`. All the normal quote checks still apply (maker registered, signature, nonce,
  expiry, price band around the index, margin). Clear the trigger after it fires.
  Event `TriggerExecuted(market, account, keeper, bool takeProfit, uint256 price)`.
- Refactor `trade` so both paths share one internal settle function; `trade` keeps `q.taker == msg.sender`.
- Clear an account's trigger whenever its position reaches zero (normal close or liquidation).
- Foundry tests (`contracts/test`): set/clear, TP and SL for long and short, not-hit reverts,
  partial-size reverts, expired/bad-signature reverts, trigger cleared after close and after liquidation,
  events. All existing tests must still pass.
- Regenerate ABIs with `node scripts/export-abis.mjs` (writes `packages/core/src/abis.ts`).

### 2. HTTP API for agents (`apps/web/app/api/v1/**`, `apps/web/lib/**`)

Follow the existing style: `handle` / `ApiError` / `preflight` / `nameParam` from `lib/api.ts`, rate limits
like the existing routes, open CORS, amounts as decimal strings in base units (USDC 6 decimals, size in
WAD units of "weeks of revenue"). Every response that contains a transaction returns
`{ to, data, value: "0", chainId, rpcUrl }` so any wallet can sign and send it.

- `GET /api/v1/accounts/{address}`: every market the address has a position or margin in: market name,
  side, size, notional, entry, mark, index, margin, equity, unrealized PnL, initial and maintenance margin,
  estimated liquidation price, leverage, liquidatable, funding accrued since last settlement, trigger
  (take-profit, stop-loss). Also wallet USDC balance and allowance to PerpMarket.
- `GET /api/v1/markets/{name}/funding`: current hourly rate, who pays ("longs pay shorts" / "shorts pay longs"),
  next funding time, recent history from `FundingAccrued` events (hour, premium, rate).
- `POST /api/v1/orders/quote` `{ market, side: "long"|"short", size? | usd?, taker, reduceOnly? }`:
  get quotes from the registered makers (reuse the existing quote-buyer logic behind `/api/quotes`: Perp2AI
  pays the makers' x402 fee), return the best quote, its signature, all quotes, and the `trade(quote, sig)`
  transaction for the taker to sign.
- `POST /api/v1/orders/close` `{ market, taker }`: quote for exactly the opposite of the current position
  plus the trade transaction.
- `POST /api/v1/tx/deposit` `{ market, amount, from }`: transactions to send in order (USDC approve when
  the allowance is short, then `deposit`).
- `POST /api/v1/tx/withdraw` `{ market, amount }`.
- `POST /api/v1/tx/tpsl` `{ market, takeProfit, stopLoss, from }`: the `setTrigger` transaction; reject a
  take-profit or stop-loss on the wrong side of the current mark for the caller's position.
- Document every new endpoint in `apps/web/lib/openapi.ts` and in `apps/web/public/llms.txt` (or wherever
  llms.txt is served from), with a worked example of the full flow.

### 3. Keeper (`agents/src`)

The liquidator agent also executes triggers: each pass, for each listed market, find accounts with a trigger
whose condition holds, buy a maker quote over x402 for taker = that account and size = -position, call
`executeTrigger`. Check `agents/src/market-maker.ts` lets a payer request a quote for a different taker; fix
it if not. Keep it in the existing `liquidator` service in `docker-compose.yml`.

### 4. Example agent (`agents/src/examples/trade-agent.ts`)

A runnable agent that uses only the HTTP API and its own key: deposit, open a long, read the position,
set take-profit and stop-loss, read funding, close, withdraw. It is the integration test: run it against the
local stack (`pnpm dev`, see README) and make it pass. Add a `pnpm` script for it.

### 5. Optional, if everything above is done and verified

An MCP server (`agents/src/mcp.ts`, stdio) exposing the same flow as tools (markets, revenue, account,
funding, quote, close, deposit, withdraw, tpsl), signing with a key from the environment.

## Rules

- Do NOT deploy anything, do NOT send transactions to Hedera testnet, Sepolia or any public network, do NOT
  read, print or copy secrets, do NOT edit `.env` or `.env.server` (only `.env.example`), do NOT `git push`.
  Local chain (anvil, `pnpm dev`) only.
- Do NOT edit frontend files: `apps/web/components/**`, `apps/web/app/**/page.tsx`, any `*.css`. The UI is
  being redesigned in parallel; the UI will call your API.
- No new dependencies unless unavoidable. TypeScript strict, viem, match the surrounding code.
- Verify before you finish: `forge test` in `contracts`, `pnpm -r typecheck` (or each package's `tsc`),
  core tests, and the example agent end to end on the local stack.
- Commit on this branch in logical commits with clear messages.
- Finish with a short report: what you built, endpoint list, test results with counts, anything not done
  and why.
