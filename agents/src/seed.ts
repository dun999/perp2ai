/**
 * Local only. Builds the demo economy on a fresh local chain:
 *  - ENS-style names for 4 underlying agents and 2 market makers (address + endpoint records)
 *  - USDC for everyone, 40 independent payers funded by an "exchange", 6 sybils funded by an owner
 *  - 14 days of real USDC payments into the agents, hour by hour, so the indexers have history
 */
import { createTestClient, erc20Abi, http, parseEther, type Address } from 'viem';
import {
  DAY,
  DEMO_AGENTS,
  DEMO_MAKERS,
  HOUR,
  RECORDS,
  agentRegistrarAbi,
  labelOf,
  registerAgentName,
  signRegistration,
  submitRegistration,
  ROLES,
  localAccount,
  localChain,
  localKey,
  mockUsdcAbi,
  nodeOf,
  perpMarketAbi,
  publicClientFor,
  usdc,
} from '@perp2ai/core';
import { loadDeployment } from '@perp2ai/core/node';
import { poisson, rng, walletFor, type Wallet } from './lib/ctx';

const pub = publicClientFor(31337);
const test = createTestClient({ mode: 'anvil', chain: localChain, transport: http() });
const dep = loadDeployment(31337);
if (!dep) throw new Error('deploy first');

const wallets = new Map<number, Wallet>();
const W = (i: number) => {
  let w = wallets.get(i);
  if (!w) wallets.set(i, (w = walletFor(localKey(i), 31337)));
  return w;
};
const A = (i: number): Address => localAccount(i).address;
const payers = Array.from({ length: ROLES.payers }, (_, i) => ROLES.payersFrom + i);
const sybils = Array.from({ length: ROLES.sybils }, (_, i) => ROLES.sybilsFrom + i);
const latePayers = payers.slice(-4);
const rand = rng(42);

async function wait(hash: `0x${string}`) {
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`tx failed ${hash}`);
}
const pay = (from: number, to: Address, amount: bigint) =>
  W(from).writeContract({ address: dep!.usdc, abi: erc20Abi, functionName: 'transfer', args: [to, amount] });
const warp = async (seconds: number) => {
  await test.increaseTime({ seconds });
  await test.mine({ blocks: 1 });
};

console.log('seed: gas for every role');
const roleIndexes = new Set<number>([
  ROLES.deployer, ...ROLES.owners, ...ROLES.indexers, ...ROLES.makers, ...ROLES.traders, ROLES.liquidator, ROLES.relayer,
  ROLES.exchange, ...ROLES.agentWallets, ROLES.webQuoter, ROLES.ensRelayer, ROLES.demoUser, ...payers, ...sybils,
]);
for (const i of roleIndexes) await test.setBalance({ address: A(i), value: parseEther('1000') });

console.log('seed: agent names from the permissionless registrar');
const deployer = W(ROLES.deployer);
const registrar = dep.registrar;
if (!registrar) throw new Error('no agent registrar in the deployment');
for (const [i, a] of DEMO_AGENTS.entries()) {
  const owner = W(a.ownerIndex);
  const name = { label: labelOf(a.name), addr: A(a.walletIndex), texts: [{ key: RECORDS.service, value: `http://127.0.0.1:${a.port}/v1/run` }, { key: 'description', value: a.service }] };
  if (i % 2 === 0) {
    // the agent's owner claims the name in its own transaction
    await registerAgentName(owner, pub, registrar, name);
  } else {
    // the owner only signs; a relayer pays the gas and the name still goes to the signer
    const { request, signature } = await signRegistration(owner, pub, registrar, name);
    await submitRegistration(W(ROLES.ensRelayer), pub, registrar, request, signature);
  }
  // sponsored: the owner lets Perp2AI's relayer write perp2ai.index / perp2ai.mark
  if (a.sponsored) wait(await owner.writeContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'approve', args: [nodeOf(a.name), A(ROLES.relayer), true] }));
}
for (const m of DEMO_MAKERS) {
  await registerAgentName(W(m.index), pub, registrar, { label: labelOf(m.name), addr: A(m.index), texts: [{ key: RECORDS.quote, value: `http://127.0.0.1:${m.port}/quote` }] });
}

console.log('seed: market parameters for the demo (small-agent threshold $500/week)');
await wait(
  await deployer.writeContract({
    address: dep.perp,
    abi: perpMarketAbi,
    functionName: 'setParams',
    args: [
      {
        takerFeeBps: 10, liqFeeBps: 100, mmOfImBps: 5_000, oiCapBps: 10_000, maxPremiumBps: 5_000, markAlphaBps: 2_000,
        fundingDivisor: 24, volTargetBps: 5_000, maxLeverageBps: 100_000, smallAgentLeverageBps: 20_000,
        minPayers: 10, minActiveDays: 7, maxIndexAge: 3n * 3600n, smallRevenue: usdc(500),
      },
    ],
  }),
);

await wait(await deployer.writeContract({ address: dep.perp, abi: perpMarketAbi, functionName: 'setMinOiCap', args: [usdc(10_000)] }));

console.log('seed: USDC');
const mint = async (to: Address, dollars: number) =>
  wait(await deployer.writeContract({ address: dep.usdc, abi: mockUsdcAbi, functionName: 'mint', args: [to, usdc(dollars)] }));
await mint(A(ROLES.exchange), 1_000_000);
for (const i of ROLES.traders) await mint(A(i), 50_000);
for (const i of ROLES.makers) await mint(A(i), 250_000);
for (const i of ROLES.owners) await mint(A(i), 30_000);
await mint(A(ROLES.liquidator), 1_000);
await mint(A(ROLES.webQuoter), 2_000);

// 40 independent payers funded by an exchange; 6 sybils funded by the summarizer agent's owner
for (const p of payers) if (!latePayers.includes(p)) await wait(await pay(ROLES.exchange, A(p), usdc(4_000)));
const summarizer = DEMO_AGENTS.find((a) => labelOf(a.name) === 'summarizer')!;
for (const s of sybils) await wait(await pay(summarizer.ownerIndex, A(s), usdc(3_000)));

// who uses which agent: every payer uses 2-3 agents, so they have independent history
const audience = new Map<string, number[]>(DEMO_AGENTS.map((a) => [a.name, []]));
for (const p of payers) {
  const picks = [...DEMO_AGENTS].sort(() => rand() - 0.5).slice(0, 2 + Math.floor(rand() * 2));
  for (const a of picks) audience.get(a.name)!.push(p);
}

console.log('seed: 16 days pass, then 14 days of payments, hour by hour');
await warp(16 * DAY);
const daysNoise = DEMO_AGENTS.map((a) => Array.from({ length: 15 }, () => Math.max(0.15, 1 + (rand() * 2 - 1) * a.noise * 1.6)));
let sent = 0;
for (let h = 0; h < 14 * 24; h++) {
  const day = Math.floor(h / 24);
  if (h === 9 * 24) for (const p of latePayers) await wait(await pay(ROLES.exchange, A(p), usdc(2_000)));
  const live = (p: number) => h >= 9 * 24 || !latePayers.includes(p);
  const hashes: `0x${string}`[] = [];
  for (const [ai, a] of DEMO_AGENTS.entries()) {
    const rate = (a.rate[0] + ((a.rate[1] - a.rate[0]) * h) / (14 * 24)) * daysNoise[ai][day];
    const n = poisson(rate / 24, rand);
    const crowd = audience.get(a.name)!.filter(live);
    for (let k = 0; k < n; k++) {
      // a few heavy users per agent, so the 10% cap has something to do
      const p = crowd[Math.floor(rand() ** 2 * crowd.length)];
      hashes.push(await pay(p, A(a.walletIndex), usdc(a.price)));
      sent++;
    }
  }
  // wash payments: the owner's sybils pay its own agent to pump the index
  if (rand() < 0.6) {
    const s = sybils[Math.floor(rand() * sybils.length)];
    hashes.push(await pay(s, A(summarizer.walletIndex), usdc(summarizer.price * 5)));
    sent++;
  }
  if (hashes.length) await wait(hashes[hashes.length - 1]);
  await warp(HOUR);
  if (h % 24 === 23) process.stdout.write(`  day ${day + 1}/14, ${sent} payments\n`);
}

console.log(`seed: done, ${sent} payments on chain`);
process.exit(0);
