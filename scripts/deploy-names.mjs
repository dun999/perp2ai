// Deploys the permissionless agent registrar on an ENS chain (Sepolia by default) and makes it the
// parent name's resolver, so every ENS client resolves <label>.perp2ai.eth through it (ENSIP-10).
// Uses Foundry's `cast` and `forge`.
//
// Before running: register the parent (AGENT_PARENT, default perp2ai.eth) in the ENS app to the
// deployer's address. Works with ENS v2 (Sepolia today), and with v1 names, wrapped or not.
//
//   pnpm deploy:names            uses .env: ENS_RPC_URL, ENS_DEPLOYER_KEY (or PRIVATE_KEY)
//   pnpm deploy:names --check    only reports what it would do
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
const checkOnly = process.argv.includes('--check');
const rpc = env.ENS_RPC_URL;
const key = env.ENS_DEPLOYER_KEY || env.PRIVATE_KEY;
if (!rpc || !key) {
  console.error('set ENS_RPC_URL and ENS_DEPLOYER_KEY (or PRIVATE_KEY) in .env');
  process.exit(1);
}

const REGISTRY = env.ENS_REGISTRY || '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e';
const KNOWN = {
  1: { wrapper: '0xD4416b13d2b3a9aBae7AcD5D6C2BbDBE25686401' },
  // ENS v2 on Sepolia: .eth names live in the ETH registry under the v2 root
  11155111: { wrapper: '0x0635513f179D50A207757E05759CbD106d7dFcE8', v2EthRegistry: '0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4' },
};
const ZERO = '0x0000000000000000000000000000000000000000';

function cast(args) {
  const r = spawnSync('cast', args, { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr.trim().split('\n')[0]);
  return r.stdout.trim().split(' ')[0];
}
const call = (to, sig, ...a) => {
  try {
    return cast(['call', to, sig, ...a, '--rpc-url', rpc]);
  } catch {
    return null;
  }
};
const send = (to, sig, ...a) => cast(['send', to, sig, ...a, '--rpc-url', rpc, '--private-key', key]);
const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

const chainId = Number(cast(['chain-id', '--rpc-url', rpc]));
const known = KNOWN[chainId] ?? {};
const parent = env.AGENT_PARENT || 'perp2ai.eth';
const labels = parent.split('.');
const node = cast(['namehash', parent]);
const me = cast(['wallet', 'address', '--private-key', key]);
console.log(`chain ${chainId}, parent ${parent}, deployer ${me}`);

// How the deployer controls the parent decides how its resolver gets set.
function findControl() {
  const v2 = env.ENS_V2_ETH_REGISTRY || known.v2EthRegistry;
  if (v2 && labels.length === 2 && labels[1] === 'eth') {
    const tokenId = call(v2, 'getTokenId(uint256)(uint256)', cast(['keccak', labels[0]]));
    if (tokenId && same(call(v2, 'ownerOf(uint256)(address)', tokenId), me)) {
      return { how: 'ENS v2 registry', set: (r) => send(v2, 'setResolver(uint256,address)', tokenId, r) };
    }
  }
  const owner = call(REGISTRY, 'owner(bytes32)(address)', node);
  if (same(owner, me)) return { how: 'ENS v1 registry', set: (r) => send(REGISTRY, 'setResolver(bytes32,address)', node, r) };
  const wrapper = env.ENS_NAME_WRAPPER || known.wrapper;
  if (wrapper && same(owner, wrapper) && same(call(wrapper, 'ownerOf(uint256)(address)', node), me)) {
    return { how: 'ENS NameWrapper', set: (r) => send(wrapper, 'setResolver(bytes32,address)', node, r) };
  }
  return null;
}

const control = findControl();
console.log(control ? `the deployer controls ${parent} through the ${control.how}` : `the deployer does not control ${parent}; its owner will have to set the resolver`);
if (checkOnly) process.exit(0);

// gas comes from the node's own estimate: Sepolia prices new state above what forge's local EVM assumes
const r = spawnSync('forge', ['script', 'script/DeployRegistrar.s.sol', '--rpc-url', rpc, '--broadcast', '--slow', '--skip-simulation', '--gas-estimate-multiplier', '110'], {
  cwd: join(root, 'contracts'),
  env: { ...env, PRIVATE_KEY: key, AGENT_PARENT: parent },
  stdio: 'inherit',
});
if (r.status !== 0) process.exit(r.status ?? 1);
const out = JSON.parse(readFileSync(join(root, 'deployments', `ens-${chainId}.json`), 'utf8'));
console.log(`\nregistrar ${out.registrar}, written to deployments/ens-${chainId}.json`);

if (control) {
  control.set(out.registrar);
  console.log(`${parent} now resolves through the registrar; agents can claim names.`);
} else {
  console.log(`Set the resolver of ${parent} to ${out.registrar} in the ENS app (Records, Resolver, custom).`);
}
console.log('Set ENS_RELAYER_KEY (a funded key on this chain) so the web app relays signed registrations.');
