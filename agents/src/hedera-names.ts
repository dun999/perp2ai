/**
 * Registers the demo agents and market makers under the agent parent on Sepolia ENS, through the
 * permissionless registrar, with their Hedera payment addresses and public x402 endpoints:
 *  - owners of sponsored agents claim their names themselves, then approve Perp2AI's relayer to
 *    write perp2ai.index and perp2ai.mark,
 *  - the other agents and the makers only sign; the ENS relayer submits and pays the gas.
 * Names that already exist are left alone. Reads .env (run after hedera:setup and deploy:names).
 */
import { createWalletClient, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import {
  DEMO_AGENTS,
  DEMO_MAKERS,
  RECORDS,
  agentRegistrarAbi,
  labelOf,
  nodeOf,
  publicClientFor,
  registerAgentName,
  signRegistration,
  submitRegistration,
} from '@perp2ai/core';
import { loadEnsDeployment } from '@perp2ai/core/node';

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};
const rpc = env('ENS_RPC_URL');
const pub = publicClientFor(11155111, rpc);
const ens = loadEnsDeployment(11155111);
if (!ens) throw new Error('no deployments/ens-11155111.json: run pnpm deploy:names first');
const registrar = ens.registrar;
const base = env('PUBLIC_URL').replace(/\/$/, '');
const wallet = (k: string) => createWalletClient({ account: privateKeyToAccount(k as Hex), chain: sepolia, transport: http(rpc) });
const relayer = wallet(env('ENS_RELAYER_KEY'));
const perpRelayer = privateKeyToAccount(env('RELAYER_KEY') as Hex).address;

const taken = async (label: string) => !(await pub.readContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'available', args: [label] }));

for (const [i, a] of DEMO_AGENTS.entries()) {
  const label = labelOf(a.name);
  const owner = wallet(env(`OWNER_KEY_${i}`));
  const req = {
    label,
    addr: env(`AGENT_WALLET_${i}`) as Hex,
    texts: [
      { key: RECORDS.service, value: `${base}/x402/${label}/v1/run` },
      { key: 'description', value: a.service },
      { key: 'url', value: `${base}/markets/${a.name}` },
    ],
  };
  if (await taken(label)) {
    console.log(`${a.name} already registered`);
  } else if (a.sponsored) {
    await registerAgentName(owner, pub, registrar, req);
    console.log(`${a.name} registered by its owner ${owner.account.address}`);
  } else {
    const { request, signature } = await signRegistration(owner, pub, registrar, req);
    const tx = await submitRegistration(relayer, pub, registrar, request, signature);
    console.log(`${a.name} signed by ${owner.account.address}, relayed in ${tx}`);
  }
  if (a.sponsored) {
    const ok = await pub.readContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'isDelegate', args: [nodeOf(a.name), perpRelayer] });
    if (!ok) {
      const hash = await owner.writeContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'approve', args: [nodeOf(a.name), perpRelayer, true] });
      await pub.waitForTransactionReceipt({ hash });
      console.log(`  ${a.name}: Perp2AI relayer may write its market records`);
    }
  }
}

for (const [i, m] of DEMO_MAKERS.entries()) {
  const label = labelOf(m.name);
  if (await taken(label)) {
    console.log(`${m.name} already registered`);
    continue;
  }
  const maker = wallet(env(`MAKER_KEY_${i}`));
  const { request, signature } = await signRegistration(maker, pub, registrar, {
    label,
    addr: maker.account.address,
    texts: [{ key: RECORDS.quote, value: `${base}/makers/${i}/quote` }, { key: 'description', value: `Market maker, ${m.spreadBps / 100}% spread` }],
  });
  const tx = await submitRegistration(relayer, pub, registrar, request, signature);
  console.log(`${m.name} signed by ${maker.account.address}, relayed in ${tx}`);
}
process.exit(0);
