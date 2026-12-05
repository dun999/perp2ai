/**
 * Local only: the agents' customers. Every simulated hour, payers call the underlying agents'
 * services over x402 (real USDC payments on the local chain), at the demo rates, and the owner's
 * sybils keep trying to pump summarizer.perp2ai.eth.
 */
import { DEMO_AGENTS, RECORDS, ROLES, evmPayer, fetchWithPayment, localKey, usdc } from '@perp2ai/core';
import { ctx, every, chainNow, poisson, rng, walletFor, MODE } from './lib/ctx';

if (MODE !== 'local') throw new Error('payers simulate demand on the local stack only');

const c = ctx({ name: 'payers', keyIndex: ROLES.exchange });
const rand = rng(7);
const payerIdx = Array.from({ length: ROLES.payers }, (_, i) => ROLES.payersFrom + i);
const sybilIdx = Array.from({ length: ROLES.sybils }, (_, i) => ROLES.sybilsFrom + i);
const payer = (i: number) => evmPayer(walletFor(localKey(i), 31337), c.pub);
const payers = new Map(payerIdx.map((i) => [i, payer(i)]));
const sybils = sybilIdx.map(payer);

const endpoints = new Map<string, string>();
for (const a of DEMO_AGENTS) {
  const url = await c.names.text(a.name, RECORDS.service);
  if (!url) throw new Error(`${a.name} has no ${RECORDS.service} record`);
  endpoints.set(a.name, url);
}

const start = await chainNow(c.pub);
let lastHour = Math.floor(start / 3600);
const prompts = [
  'Agents pay agents for work. Revenue is public on Hedera. Markets can price it.',
  'TODO: remove any eval before shipping the parser.',
  'Translate the release notes for the Lisbon team.',
  'Compare funding mechanisms across perpetual exchanges.',
];

async function call(name: string, who: ReturnType<typeof payer>, max: bigint) {
  const { response } = await fetchWithPayment(endpoints.get(name)!, { method: 'POST', body: prompts[Math.floor(rand() * prompts.length)] }, who, { maxAmount: max });
  if (!response.ok) throw new Error(`${name} ${response.status}`);
}

c.log(`payers: ${payers.size} customers and ${sybils.length} sybils calling ${DEMO_AGENTS.length} agents over x402`);
await every(1000, async () => {
  const now = await chainNow(c.pub);
  const hour = Math.floor(now / 3600);
  if (hour <= lastHour) return;
  lastHour = hour;
  const days = (now - start) / 86_400;

  const jobs: Promise<unknown>[] = [];
  const counts: string[] = [];
  for (const a of DEMO_AGENTS) {
    // keep each agent's trend going: growth, decline or flat, with noise
    const drift = (a.rate[1] - a.rate[0]) / a.rate[0] / 14;
    const rate = a.rate[1] * Math.max(0.2, 1 + drift * days) * Math.max(0.2, 1 + (rand() * 2 - 1) * a.noise);
    const n = poisson(rate / 24, rand);
    counts.push(`${a.name.split('.')[0]} ${n}`);
    for (let k = 0; k < n; k++) {
      const who = payers.get(payerIdx[Math.floor(rand() ** 2 * payerIdx.length)])!;
      jobs.push(call(a.name, who, usdc(a.price)).catch((e) => c.log('payment failed:', (e as Error).message)));
    }
  }
  if (rand() < 0.6) jobs.push(call('summarizer.perp2ai.eth', sybils[Math.floor(rand() * sybils.length)], usdc(1)).catch(() => undefined));
  await Promise.all(jobs);
  c.log(`hour ${hour}: paid calls ${counts.join(', ')}`);
});
