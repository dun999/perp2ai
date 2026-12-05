# Agent trading backend verification

An agent can deposit USDC, buy a signed maker quote, open a position, inspect funding and risk, set take-profit and stop-loss, close, and withdraw over HTTP. The service pays the x402 fees. The trader signs and broadcasts its own transactions. The existing liquidator can buy a full-close quote for another account and execute its trigger.

## Endpoints

| Method and path | Result |
| --- | --- |
| `GET /api/v1/accounts/{address}` | Wallet balance, allowance and a single-block snapshot of funded markets, positions, risk, funding and triggers |
| `GET /api/v1/markets/{name}/funding` | Hourly rate, payer direction, next funding time and recent accruals |
| `POST /api/v1/orders/quote` | Best signed quote, maker quotes and unsigned trade |
| `POST /api/v1/orders/close` | Full opposite-size quote and unsigned trade |
| `POST /api/v1/tx/deposit` | Ordered approval when needed, followed by deposit |
| `POST /api/v1/tx/withdraw` | Unsigned margin withdrawal |
| `POST /api/v1/tx/tpsl` | Unsigned update to either or both trigger prices |

Both `/api/v1/openapi.json` and `/llms.txt` include a worked trading example. Close and reduce-only quotes use the position at quote time. A subsequent fill can change what the signed trade will do. Trigger execution checks the mark and settles at the maker's quoted price within the contract's index band.

## Local results

| Check | Result |
| --- | --- |
| `forge test` | 31 passed across 2 suites, including 8 new trigger tests |
| `pnpm -r typecheck` | 3 of 3 packages passed |
| Core tests | 5 of 5 passed |
| `pnpm trade-agent` | 2 complete runs, each with 2 maker quotes and 6 confirmed wallet transactions |
| Keeper | 1 live short closed by the liquidator, confirmed by its indexed keeper address in `TriggerExecuted` and cleared triggers |
| API checks | Verified all 7 routes in both guides, CORS, input rejection, allowance reuse, best bid and reduce-only sizing |
| Optional stdio MCP server | All 9 tools exercised, including quote preview and a 6-transaction wallet flow |

The final example deposited 100 USDC, closed, withdrew 99.911065 USDC, and verified the wallet credit and empty position list. Both maker services, the relayer, the liquidator and the API ran in the local stack. Anvil chain 31337 started through `pnpm dev` with `PERP2AI_LOCAL_GENESIS` pointing to a Foundry test fixture and a matching local address manifest. This skipped the deployment broadcast. The test stack was shut down after verification.

The MCP entry point is `node --import tsx src/mcp.ts` from `agents/`, with `TRADE_AGENT_KEY` supplied by its caller for a funded Anvil wallet. All handoff items, including the optional server, were completed on the local branch.
