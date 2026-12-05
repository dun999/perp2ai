// Registers the agent parent (AGENT_PARENT, default perp2ai.eth) on Sepolia's ENS v2 registrar to the
// deployer, so `pnpm deploy:names` can point it at the agent registrar. ENS v2 registration is
// commit-reveal and is paid in Sepolia's test USDC, which anyone can mint. Uses Foundry's `cast`.
//
//   ENS_RPC_URL=… ENS_DEPLOYER_KEY=0x… node scripts/register-parent.mjs [--check]
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
const rpc = env.ENS_RPC_URL;
const key = env.ENS_DEPLOYER_KEY;
if (!rpc || !key) {
  console.error('set ENS_RPC_URL and ENS_DEPLOYER_KEY');
  process.exit(1);
}

// ENS v2 on Sepolia
const ETH_REGISTRY = env.ENS_V2_ETH_REGISTRY || '0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4';
const REGISTRAR = env.ENS_V2_REGISTRAR || '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3';
const PAY_TOKEN = env.ENS_V2_PAYMENT_TOKEN || '0x240b0316Df57887DBBE58b586508b19e633a14aa';
const ZERO = '0x0000000000000000000000000000000000000000';
const ZERO32 = '0x' + '00'.repeat(32);
const YEAR = '31536000';

function cast(args) {
  const r = spawnSync('cast', args, { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr.trim().split('\n').slice(-1)[0]);
  return r.stdout.trim().split(' ')[0];
}
const call = (to, sig, ...a) => cast(['call', to, sig, ...a, '--rpc-url', rpc]);
const send = (to, sig, ...a) => cast(['send', to, sig, ...a, '--rpc-url', rpc, '--private-key', key]);
const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

const parent = env.AGENT_PARENT || 'perp2ai.eth';
const [label, tld] = parent.split('.');
if (tld !== 'eth' || parent.split('.').length !== 2) throw new Error(`${parent} is not a second-level .eth name`);
const me = cast(['wallet', 'address', '--private-key', key]);
const tokenId = call(ETH_REGISTRY, 'getTokenId(uint256)(uint256)', cast(['keccak', label]));
let owner = ZERO;
try {
  owner = call(ETH_REGISTRY, 'ownerOf(uint256)(address)', tokenId);
} catch {}

console.log(`chain ${cast(['chain-id', '--rpc-url', rpc])}, ${parent}, deployer ${me}, owner now ${owner}`);
if (same(owner, me)) {
  console.log(`${parent} already belongs to the deployer`);
  process.exit(0);
}
if (owner !== ZERO) {
  console.error(`${parent} belongs to ${owner}; pick another AGENT_PARENT`);
  process.exit(1);
}
if (process.argv.includes('--check')) process.exit(0);

// pay in Sepolia test USDC: mint some (open to anyone on Sepolia) and approve the registrar
const balance = BigInt(call(PAY_TOKEN, 'balanceOf(address)(uint256)', me));
if (balance < 100_000_000n) send(PAY_TOKEN, 'mint(address,uint256)', me, '1000000000');
send(PAY_TOKEN, 'approve(address,uint256)', REGISTRAR, '1000000000');

const secret = '0x' + randomBytes(32).toString('hex');
const commitment = call(REGISTRAR, 'makeCommitment(string,address,bytes32,address,address,uint64,bytes32)(bytes32)', label, me, secret, ZERO, ZERO, YEAR, ZERO32);
send(REGISTRAR, 'commit(bytes32)', commitment);
const wait = Number(call(REGISTRAR, 'MIN_COMMITMENT_AGE()(uint64)')) + 5;
console.log(`committed; waiting ${wait}s before registering`);
await new Promise((r) => setTimeout(r, wait * 1000));
send(REGISTRAR, 'register(string,address,bytes32,address,address,uint64,address,bytes32)', label, me, secret, ZERO, ZERO, YEAR, PAY_TOKEN, ZERO32);

owner = call(ETH_REGISTRY, 'ownerOf(uint256)(address)', tokenId);
console.log(same(owner, me) ? `${parent} registered to ${me} for a year` : `registration did not land: owner is ${owner}`);
process.exit(same(owner, me) ? 0 : 1);
