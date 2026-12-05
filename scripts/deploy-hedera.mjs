// Deploys Perp2AI to Hedera testnet (or mainnet) with values from .env, and writes
// deployments/<chainId>.json for the agents and the web app.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
const file = join(root, '.env');
if (existsSync(file)) {
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*([^#\n]*)/);
    if (m && !(m[1] in process.env)) env[m[1]] = m[2].trim();
  }
}
for (const k of ['PRIVATE_KEY', 'INDEXERS', 'HEDERA_RPC_URL']) {
  if (!env[k]) {
    console.error(`missing ${k} in .env (see .env.example)`);
    process.exit(1);
  }
}
env.HEALTH_SCHEDULE ??= 'true';
const r = spawnSync('forge', ['script', 'script/Deploy.s.sol', '--rpc-url', env.HEDERA_RPC_URL, '--broadcast', '--slow', '--skip-simulation'], {
  cwd: join(root, 'contracts'),
  env,
  stdio: 'inherit',
});
process.exit(r.status ?? 1);
