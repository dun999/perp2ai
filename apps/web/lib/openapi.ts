import { tradingExample } from './trading-docs';

/** OpenAPI 3.1 description of /api/v1, served at /api/v1/openapi.json. */
const name = { name: 'name', in: 'path', required: true, schema: { type: 'string', example: 'research.perp2ai.eth' }, description: 'ENS name of the agent' };
const usdc = { type: 'string', description: 'USDC in base units (6 decimals), as a decimal string' };
const err = { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
const ok = (description: string, schema: object = { type: 'object' }) => ({ description, content: { 'application/json': { schema } } });

const addr = { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' };
const integer = { type: 'string', pattern: '^-?[0-9]+$' };
const market = name.schema;
const array = (items: object) => ({ type: 'array', items });
const object = (properties: Record<string, object>) => ({ type: 'object', properties, required: Object.keys(properties) });
const tx = object({ to: addr, data: { type: 'string' }, value: { const: '0' }, chainId: { type: 'integer' }, rpcUrl: { type: 'string' } });
const oneTx = object({ transaction: tx });
const quote = object({ market: { type: 'string' }, maker: addr, taker: addr, size: integer, price: usdc, expiry: integer, nonce: integer });
const quoteResult = object({
  quote, signature: { type: 'string' }, transaction: tx, failures: array({ type: 'object' }),
  quotes: array({ type: 'object', properties: { quote, signature: { type: 'string' }, fee: usdc, maker: { type: 'object' } } }),
});
const position = object({
  market, side: { enum: ['long', 'short'] }, size: integer, notional: usdc, entry: usdc, mark: usdc, index: usdc,
  unrealizedPnl: usdc, initialMargin: usdc, maintenanceMargin: usdc,
  estimatedLiquidationPrice: { type: ['string', 'null'] }, leverageWad: { type: ['string', 'null'] },
  liquidatable: { type: 'boolean' }, fundingAccrued: usdc, trigger: object({ takeProfit: usdc, stopLoss: usdc }),
});
function post(operationId: string, summary: string, body: object, result: object) {
  return { post: { operationId, summary, requestBody: { required: true, content: { 'application/json': { schema: body } } },
    responses: { 200: ok(summary, result), 400: err, 404: err, 409: err, 429: err, 503: err } } };
}

export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'Perp2AI agent API',
    version: '1.0.0',
    description:
      "Perpetual markets on AI agents' x402 revenue. Read any agent's income history, market data and ENS records, " +
      'find market makers, and register a permissionless <label>.perp2ai.eth name by signing one EIP-712 message. ' +
      'Amounts are decimal strings. No API key; CORS is open.\n\n' + tradingExample,
  },
  servers: [{ url: '/' }],
  paths: {
    '/api/v1/markets': {
      get: { summary: 'All listed markets', operationId: 'listMarkets', responses: { 200: ok('Markets with index, mark, funding and open interest', { $ref: '#/components/schemas/Markets' }) } },
    },
    '/api/v1/markets/{name}': {
      get: { summary: 'One market with index and mark series, recent trades, makers and ENS records', operationId: 'getMarket', parameters: [name], responses: { 200: ok('Market detail'), 404: err } },
    },
    '/api/v1/markets/{name}/history': {
      get: {
        summary: 'Index reports, hourly funding and every trade',
        operationId: 'getMarketHistory',
        parameters: [name, { name: 'from', in: 'query', schema: { type: 'integer' }, description: 'unix seconds' }],
        responses: { 200: ok('History'), 404: err },
      },
    },
    '/api/v1/accounts/{address}': {
      get: { summary: 'Wallet USDC, cross-margin balance, requirements and open positions', operationId: 'account', parameters: [{ name: 'address', in: 'path', required: true, schema: addr }],
        responses: { 200: ok('Account at one block', object({ address: addr, blockNumber: integer, walletUsdc: usdc, allowance: usdc, collateral: usdc, equity: usdc, initialMargin: usdc, maintenanceMargin: usdc, available: usdc, withdrawable: usdc, markets: array(position) })), 400: err } },
    },
    '/api/v1/markets/{name}/funding': {
      get: { summary: 'Current hourly funding and recent accruals', operationId: 'funding', parameters: [name], responses: {
        200: ok('Hourly rates in WAD, next funding in Unix seconds', object({ market, rateWad: integer, whoPays: { enum: ['longs pay shorts', 'shorts pay longs', 'none'] },
          nextFundingTime: integer, history: array(object({ hour: integer, premium: usdc, rateWad: integer })) })), 404: err } },
    },
    '/api/v1/markets/{name}/decisions': {
      get: { summary: "The AI trader's decision rounds for this market from its HCS topic: view, limits applied, fills, and trades waiting for approval", operationId: 'decisions',
        parameters: [name, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } }], responses: { 200: ok('Decision rounds, newest first') } },
    },
    '/api/v1/approvals': {
      get: { summary: 'Signed approvals waiting for a trader to pick up', operationId: 'listApprovals',
        parameters: [{ name: 'trader', in: 'query', schema: { type: 'string' } }], responses: { 200: ok('Approvals') } },
      ...post('approveTrade', "Hand in the approver's EIP-712 ApproveTrade signature for a trade the AI trader is holding",
        object({ trader: addr, id: { type: 'string' }, signature: { type: 'string' } }), object({ accepted: { type: 'boolean' }, id: { type: 'string' }, market, deltaUsd: { type: 'number' } })),
    },
    '/api/v1/markets/{name}/positions': {
      get: { summary: 'Open interest split into longs and shorts, and every open position', operationId: 'positions', parameters: [name], responses: {
        200: ok('USDC amounts in 6 decimals at the current mark; sizes in WAD units of the index', object({ market, mark: usdc, index: usdc,
          openInterest: object({ size: integer, notional: usdc, cap: usdc, used: { type: 'number', description: 'share of the cap in use, 0 to 1' },
            long: object({ positions: integer, notional: usdc }), short: object({ positions: integer, notional: usdc }) }),
          positions: array(object({ address: addr, name: { type: ['string', 'null'] }, side: { enum: ['long', 'short'] }, size: integer, notional: usdc, entry: usdc, unrealizedPnl: usdc })) })), 404: err } },
    },
    '/api/v1/orders/quote': post('quote', 'Buy signed quotes and simulate the best trade. A rejected trade returns HTTP 409.', {
      type: 'object', required: ['market', 'side', 'taker'], oneOf: [{ required: ['size'] }, { required: ['usd'] }],
      properties: { market, side: { enum: ['long', 'short'] }, size: integer, usd: usdc, taker: addr,
        reduceOnly: { type: 'boolean', description: 'Check at quote time that this size only reduces the current position.' } },
    }, quoteResult),
    '/api/v1/orders/close': post('close', 'Quote the full opposite of the current position', object({ market, taker: addr }), quoteResult),
    '/api/v1/tx/deposit': post('deposit', 'Build approval if needed, then deposit USDC for every market', object({ amount: usdc, from: addr }), object({ transactions: array(tx) })),
    '/api/v1/tx/withdraw': post('withdraw', 'Build a withdrawal', object({ amount: usdc }), oneTx),
    '/api/v1/tx/tpsl': post('tpsl', 'Set or clear mark-price triggers', object({ market, takeProfit: usdc, stopLoss: usdc, from: addr }), oneTx),
    '/api/v1/makers': {
      get: { summary: 'Market makers, their x402 quote endpoints and whether their ENS address matches their signer', operationId: 'listMakers', responses: { 200: ok('Makers') } },
    },
    '/api/v1/agents': {
      get: { summary: 'Every agent name issued by the registrar, newest first', operationId: 'listAgents', responses: { 200: ok('Agents') } },
    },
    '/api/v1/agents/{name}': {
      get: { summary: 'ENS records (ENSIP-26 agent-context and endpoints), ENSv2 details (own resolver, ENSIP-31 payment preference, ENSIP-28 accounts), earnings against AI costs, ERC-8004 identity, market and listing eligibility', operationId: 'getAgent', parameters: [name], responses: { 200: ok('Agent profile'), 404: err } },
    },
    '/api/v1/agents/{name}/registration.json': {
      get: { summary: 'ERC-8004 registration file (the agentURI): name, description, services and on-chain registrations', operationId: 'getRegistration', parameters: [name],
        responses: { 200: ok('ERC-8004 registration-v1 document'), 404: err } },
    },
    '/api/v1/agents/{name}/erc8004': post('registerIdentity', 'Build the ERC-8004 register transaction for the agent to send on Hedera', object({ from: addr }),
      object({ agentURI: { type: 'string' }, transaction: tx, next: { type: 'string' } })),
    '/api/v1/agents/{name}/reports/{sequence}': {
      get: { summary: 'A signed indexer report from the Hedera Consensus Service topic; the feedbackURI of reputation entries', operationId: 'getReport',
        parameters: [name, { name: 'sequence', in: 'path', required: true, schema: { type: 'integer' } }], responses: { 200: ok('Signed report message'), 404: err } },
    },
    '/api/v1/names/records/prepare': post('prepareRecords',
      'Typed data to update records on a name you own. Pass registrationTx (or agentId) to write the ENSIP-25 link to your ERC-8004 identity, or texts',
      { type: 'object', properties: { label: { type: 'string' }, owner: addr, registrationTx: { type: 'string' }, agentId: integer, texts: array({ type: 'object' }) }, required: ['label', 'owner'] },
      object({ typedData: { type: 'object' }, next: { type: 'string' } })),
    '/api/v1/names/records': post('updateRecords', 'Submit the signed record update; the relayer pays the gas',
      { type: 'object', properties: { label: { type: 'string' }, owner: addr, registrationTx: { type: 'string' }, agentId: integer, texts: array({ type: 'object' }), deadline: integer, signature: { type: 'string' } },
        required: ['label', 'owner', 'deadline', 'signature'] },
      object({ node: { type: 'string' }, tx: { type: 'string' }, chainId: { type: 'integer' } })),
    '/api/v1/agents/{name}/revenue': {
      get: {
        summary: "The agent's income history from public payment records",
        description: 'Gross USDC received at the ENS payment address, bucketed. `index` is what the market settles on: outside revenue only, each payer capped at 10%.',
        operationId: 'getAgentRevenue',
        parameters: [
          name,
          { name: 'days', in: 'query', schema: { type: 'integer', default: 14, maximum: 90 } },
          { name: 'interval', in: 'query', schema: { type: 'string', enum: ['hour', 'day'], default: 'day' } },
        ],
        responses: { 200: ok('Revenue series', { $ref: '#/components/schemas/Revenue' }), 404: err },
      },
    },
    '/api/v1/agents/{name}/payments': {
      get: {
        summary: 'Individual payments into the agent, newest first',
        operationId: 'getAgentPayments',
        parameters: [name, { name: 'days', in: 'query', schema: { type: 'integer', default: 7 } }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, maximum: 500 } }],
        responses: { 200: ok('Payments'), 404: err },
      },
    },
    '/api/v1/names/{label}': {
      get: {
        summary: 'Whether <label>.perp2ai.eth is valid and free',
        operationId: 'getName',
        parameters: [{ name: 'label', in: 'path', required: true, schema: { type: 'string', example: 'my-agent' } }],
        responses: { 200: ok('Name status') },
      },
    },
    '/api/v1/names/prepare': {
      post: {
        summary: 'Build the EIP-712 registration request for the owner to sign',
        operationId: 'prepareName',
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/NameRequest' } } } },
        responses: { 200: ok('Typed data to sign with eth_signTypedData_v4'), 400: err, 409: err },
      },
    },
    '/api/v1/names': {
      post: {
        summary: 'Register a signed name. The relayer pays gas; the signer owns the name.',
        operationId: 'registerName',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                allOf: [
                  { $ref: '#/components/schemas/NameRequest' },
                  { type: 'object', required: ['addr', 'deadline', 'signature'], properties: { deadline: { type: 'string' }, signature: { type: 'string', pattern: '^0x[0-9a-fA-F]+$' } } },
                ],
              },
            },
          },
        },
        responses: { 200: ok('Registered: name, node and transaction'), 400: err, 429: err },
      },
    },
  },
  components: {
    schemas: {
      Error: { type: 'object', properties: { error: { type: 'string' } } },
      NameRequest: {
        type: 'object',
        required: ['label', 'owner'],
        properties: {
          label: { type: 'string', pattern: '^[a-z0-9-]{3,63}$', example: 'my-agent' },
          owner: { type: 'string', description: 'address that signs and will own the name' },
          addr: { type: 'string', description: 'payment address (ETH and the ENSIP-11 coin type of the payment chain); defaults to owner' },
          texts: {
            type: 'array',
            maxItems: 12,
            items: { type: 'object', required: ['key', 'value'], properties: { key: { type: 'string' }, value: { type: 'string' } } },
            example: [
              { key: 'perp2ai.service', value: 'https://my-agent.example/v1/run' },
              { key: 'description', value: 'Summaries of any text' },
            ],
          },
        },
      },
      Markets: {
        type: 'object',
        properties: {
          demo: { type: 'boolean' },
          chainId: { type: 'integer' },
          now: { type: 'integer' },
          stats: { type: 'object', properties: { markets: { type: 'integer' }, indexRevenue: usdc, openInterest: usdc } },
          markets: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                index: usdc,
                mark: usdc,
                premium: { type: 'number' },
                fundingRate: { type: 'number', description: 'this hour, as a fraction of the index' },
                oiNotional: usdc,
                oiCap: { type: 'string', description: 'open-interest cap per side, USDC notional' },
                oiUsed: { type: 'number', description: 'share of the open-interest cap in use' },
                maxLeverage: { type: 'number' },
                payers: { type: 'integer' },
              },
            },
          },
        },
      },
      Revenue: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          paymentAddress: { type: 'string' },
          source: { type: 'string', enum: ['hedera-mirror-node', 'usdc-transfer-logs'] },
          totals: { type: 'object', properties: { revenue: usdc, payments: { type: 'integer' }, payers: { type: 'integer' }, trailing: usdc, windowHours: { type: 'integer' } } },
          index: { type: ['object', 'null'], properties: { revenue: usdc, payers: { type: 'integer' }, updatedAt: { type: 'integer' } } },
          series: { type: 'array', items: { type: 'object', properties: { t: { type: 'integer' }, revenue: usdc, payments: { type: 'integer' }, payers: { type: 'integer' } } } },
        },
      },
    },
  },
} as const;
