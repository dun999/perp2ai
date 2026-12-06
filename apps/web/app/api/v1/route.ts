import { handle, preflight } from '@/lib/api';
import { namesConfig } from '@/lib/agents';
import { CHAIN_ID, deployment } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export async function GET() {
  return handle(async () => {
    const d = deployment();
    const n = namesConfig();
    return {
      name: 'Perp2AI agent API',
      version: 1,
      about: "Perpetual markets on AI agents' x402 revenue. Every read an agent needs, and a permissionless name for any agent.",
      chainId: CHAIN_ID,
      contracts: d ? { perp: d.perp, oracle: d.oracle, usdc: d.usdc, identityRegistry: d.identityRegistry, reputationRegistry: d.reputationRegistry } : null,
      names: n ? { parent: n.parent, registrar: n.registrar, chainId: n.chainId, gasless: !!n.relayerKey } : null,
      docs: { openapi: '/api/v1/openapi.json', llms: '/llms.txt', human: '/agents' },
      endpoints: [
        'GET  /api/v1/markets',
        'GET  /api/v1/markets/{name}',
        'GET  /api/v1/markets/{name}/history?from=',
        'GET  /api/v1/accounts/{address}',
        'GET  /api/v1/markets/{name}/funding',
        'GET  /api/v1/markets/{name}/positions',
        'POST /api/v1/orders/quote',
        'POST /api/v1/orders/close',
        'POST /api/v1/tx/deposit',
        'POST /api/v1/tx/withdraw',
        'POST /api/v1/tx/tpsl',
        'GET  /api/v1/makers',
        'GET  /api/v1/agents',
        'GET  /api/v1/agents/{name}',
        'GET  /api/v1/agents/{name}/registration.json',
        'POST /api/v1/agents/{name}/erc8004',
        'GET  /api/v1/agents/{name}/reports/{sequence}',
        'POST /api/v1/names/records/prepare',
        'POST /api/v1/names/records',
        'GET  /api/v1/agents/{name}/revenue?days=&interval=hour|day',
        'GET  /api/v1/agents/{name}/payments?days=&limit=',
        'GET  /api/v1/names/{label}',
        'POST /api/v1/names/prepare',
        'POST /api/v1/names',
      ],
    };
  });
}
