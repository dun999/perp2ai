/**
 * `pnpm dev`: the whole Perp2AI market on your machine.
 * anvil -> deploy contracts -> HCS emulator -> seed 14 days of agent revenue -> every agent -> web.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DEMO_AGENTS, DEMO_MAKERS, ROLES, localAccount, localKey } from '@perp2ai/core';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const children: ChildProcess[] = [];
const palette = [36, 35, 33, 32, 34, 91, 92, 93, 94, 95, 96, 31];
let colorIx = 0;

function pipe(name: string, child: ChildProcess) {
  const color = palette[colorIx++ % palette.length];
  const tag = `\x1b[${color}m${name.padEnd(14)}\x1b[0m`;
  const out = (buf: Buffer) => {
    for (const line of buf.toString().split('\n')) if (line.trim()) console.log(`${tag} ${line}`);
  };
  child.stdout?.on('data', out);
  child.stderr?.on('data', out);
}

function start(name: string, cmd: string, args: string[], env: Record<string, string> = {}, cwd = root) {
  const child = spawn(cmd, args, { cwd, env: { ...process.env, PERP2AI_MODE: 'local', FORCE_COLOR: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  pipe(name, child);
  children.push(child);
  child.on('exit', (code) => code && code !== 0 && console.log(`${name} exited with ${code}`));
  return child;
}

function once(name: string, cmd: string, args: string[], env: Record<string, string> = {}, cwd = root) {
  return new Promise<void>((resolve, reject) => {
    const child = start(name, cmd, args, env, cwd);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${name} failed (${code})`))));
  });
}

const agent = (name: string, file: string, env: Record<string, string> = {}) =>
  start(name, 'node', ['--import', 'tsx', join(root, 'agents/src', file)], env, join(root, 'agents'));
const agentOnce = (name: string, file: string, env: Record<string, string> = {}) =>
  once(name, 'node', ['--import', 'tsx', join(root, 'agents/src', file)], env, join(root, 'agents'));

async function waitFor(url: string, init?: RequestInit, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, init);
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

function shutdown() {
  for (const c of children) c.kill('SIGTERM');
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const rpc = 'http://127.0.0.1:8545';
const rpcPing = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }) };

console.log('\nPerp2AI local stack\n');
await once('build', 'forge', ['build'], {}, join(root, 'contracts'));
await once('abis', 'node', ['scripts/export-abis.mjs']);

// A preallocated test genesis lets integration tests run the same stack without broadcasting deployments.
const genesis = process.env.PERP2AI_LOCAL_GENESIS;
const dep = join(root, 'deployments/31337.json');
if (genesis && (!existsSync(genesis) || !existsSync(dep))) {
  throw new Error('local genesis requires its matching deployments/31337.json');
}
// anvil writes its state under ~/.foundry/anvil/tmp and only removes it on a clean exit; with no anvil
// running, every folder there is a leftover from a killed run (a long stack run leaves several GB)
if (spawnSync('pgrep', ['-x', 'anvil']).status !== 0) {
  const tmp = join(homedir(), '.foundry/anvil/tmp');
  if (existsSync(tmp)) for (const d of readdirSync(tmp)) if (d.startsWith('anvil-state-')) rmSync(join(tmp, d), { recursive: true, force: true });
}
start('anvil', 'anvil', ['--port', '8545', '--chain-id', '31337', '--silent', '--gas-limit', '100000000',
  ...(genesis ? ['--init', genesis] : [])]);
await waitFor(rpc, rpcPing);

if (!genesis) {
  if (existsSync(dep)) rmSync(dep);
  await once(
    'deploy',
    'forge',
    ['script', 'script/Deploy.s.sol', '--rpc-url', rpc, '--broadcast', '--slow'],
    {
      PRIVATE_KEY: localKey(ROLES.deployer),
      INDEXERS: ROLES.indexers.map((i) => localAccount(i).address).join(','),
      QUORUM: '2',
      DEPLOY_NAMES: 'true',
    },
    join(root, 'contracts'),
  );
}

agent('hcs', 'hcs-local.ts');
await waitFor('http://127.0.0.1:5600/api/v1/topics/0.0.1/messages');

await agentOnce('seed', 'seed.ts');
await once('identities', 'node', ['--import', 'tsx', 'src/erc8004-setup.ts', '--local'], {}, join(root, 'agents'));

DEMO_AGENTS.forEach((a, i) => agent(a.name, 'underlying.ts', { AGENT: String(i) }));
for (const a of DEMO_AGENTS) await waitFor(`http://127.0.0.1:${a.port}/`);

ROLES.indexers.forEach((_, i) => agent(`indexer-${i}`, 'indexer.ts', { INDEXER: String(i) }));
agent('relayer', 'relayer.ts');
DEMO_MAKERS.forEach((m, i) => agent(m.name, 'market-maker.ts', { MAKER: String(i) }));
agent('liquidator', 'liquidator.ts');
agent('hedger', 'hedger.ts', { HEDGE_AGENT: 'summarizer.perp2ai.eth', HEDGE_SHARE: '0.25' });
agent('sponsor', 'hedger.ts', { HEDGE_AGENT: 'research.perp2ai.eth', HEDGE_SHARE: '0' });
ROLES.traders.forEach((_, i) => agent(`trader-${i}`, 'trader.ts', { TRADER: String(i) }));
agent('payers', 'payers.ts');
agent('clock', 'clock.ts', { SIM_TICK_MS: process.env.SIM_TICK_MS ?? '6000' });

start('web', 'pnpm', ['--filter', '@perp2ai/web', 'dev'], { NEXT_PUBLIC_CHAIN_ID: '31337', PORT: process.env.WEB_PORT ?? '3000' });
console.log('\n  web     http://localhost:3000\n  rpc     http://127.0.0.1:8545\n  hcs     http://127.0.0.1:5600\n');
