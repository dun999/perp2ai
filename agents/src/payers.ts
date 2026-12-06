/**
 * The agents' customers: payers call the underlying agents' services over x402 and pay per call, at
 * each demo agent's rate, while the summarizer owner's sybils keep trying to pump its index.
 *
 * Local: every simulated hour, real USDC transfers on the local chain.
 * Hedera: real time, a tick a minute, native HTS transfers. Payer keys come from PAYER_SEED; an
 * exchange account (EXCHANGE_KEY) funded them and tops them up, so they count as outside payers.
 */
import { formatUnits, type Hex } from 'viem';
import { DEMO_AGENTS, RECORDS, ROLES, deriveKey, evmPayer, fetchWithPayment, labelOf, localKey, usdc, type Payer } from '@perp2ai/core';
import { accountIdOf, hederaPayer } from '@perp2ai/core/node';
import { ctx, every, chainNow, poisson, rng, walletFor, MODE, payerFor, argInt, type Ctx } from './lib/ctx';

const hedera = MODE === 'hedera';
const c: Ctx = ctx({ name: 'payers', keyIndex: ROLES.exchange, keyEnv: 'EXCHANGE_KEY' });
const rand = rng(hedera ? Date.now() % 2147483647 : 7);

const nPayers = hedera ? argInt('PAYERS', 12) : ROLES.payers;
const nSybils = hedera ? argInt('SYBILS', 2) : ROLES.sybils;
const seed = hedera ? (process.env.PAYER_SEED as Hex | undefined) : undefined;
if (hedera && !seed) throw new Error('missing env PAYER_SEED');
const keyOf = (kind: 'payer' | 'sybil', i: number): Hex =>
  hedera ? deriveKey(seed!, `${kind}-${i}`) : localKey((kind === 'payer' ? ROLES.payersFrom : ROLES.sybilsFrom) + i);
const make = (key: Hex): Payer => (hedera ? payerFor(c, key) : evmPayer(walletFor(key, 31337), c.pub));
const payers = Array.from({ length: nPayers }, (_, i) => make(keyOf('payer', i)));
const sybils = Array.from({ length: nSybils }, (_, i) => make(keyOf('sybil', i)));

// locally each payer uses two or three agents; on Hedera, with few payers, every payer uses every
// agent, so each agent reaches the ten distinct payers a listing needs
const audience = new Map<string, Payer[]>(DEMO_AGENTS.map((a) => [a.name, hedera ? [...payers] : []]));
const pick = rng(11);
if (!hedera) for (const p of payers) for (const a of [...DEMO_AGENTS].sort(() => pick() - 0.5).slice(0, 2 + Math.floor(pick() * 2))) audience.get(a.name)!.push(p);
const turn = new Map<string, number>();
/** Locally a few heavy users per agent (so the 10% cap has work); on Hedera mostly in turn. */
function customer(agent: string): Payer {
  const crowd = audience.get(agent)!;
  if (!hedera || rand() < 0.25) return crowd[Math.floor(rand() ** 2 * crowd.length)];
  const t = turn.get(agent) ?? Math.floor(rand() * crowd.length);
  turn.set(agent, t + 1);
  return crowd[t % crowd.length];
}

const endpoints = new Map<string, string>();
const via = process.env.SERVICE_BASE?.replace(/\/$/, '');
for (const a of DEMO_AGENTS) {
  const url = via ? `${via}/${labelOf(a.name)}/v1/run` : await c.names.text(a.name, RECORDS.service);
  if (!url) throw new Error(`${a.name} has no ${RECORDS.service} record`);
  endpoints.set(a.name, url);
}

const prompts = [
  'Agents pay agents for work. Revenue is public on Hedera. Markets can price it.',
  'TODO: remove any eval before shipping the parser.',
  'Translate the release notes for the Lisbon team.',
  'Compare funding mechanisms across perpetual exchanges.',
];

async function call(name: string, who: Payer, max: bigint) {
  const { response } = await fetchWithPayment(endpoints.get(name)!, { method: 'POST', body: prompts[Math.floor(rand() * prompts.length)] }, who, { maxAmount: max });
  if (!response.ok) throw new Error(`${name} ${response.status} ${(await response.text()).slice(0, 120)}`);
}

// on testnet every agent gets at least this many calls a day, so even the priciest one reaches the
// ten outside payers a listing needs within the first day
const minPerDay = hedera ? Number(process.env.MIN_CALLS_PER_DAY ?? 30) : 0;

/** Busier in the afternoon (UTC) than at night, averaging 1 over a day, so daily totals are unchanged. */
const dayCurve = (t: number) => 1 + 0.6 * Math.cos((2 * Math.PI * ((t / 3600) % 24 - 15)) / 24);

/** Calls for one tick, `share` of a day long; `days` since start drives each agent's trend. */
function round(share: number, days: number, shape = 1) {
  const jobs: Promise<unknown>[] = [];
  const counts: string[] = [];
  for (const a of DEMO_AGENTS) {
    const drift = (a.rate[1] - a.rate[0]) / a.rate[0] / 14;
    const rate = Math.max(minPerDay, a.rate[1] * Number(process.env.DEMAND_SCALE ?? 1) * Math.max(0.2, 1 + drift * days) * Math.max(0.2, 1 + (rand() * 2 - 1) * a.noise));
    const n = poisson(rate * share * shape, rand);
    if (n) counts.push(`${labelOf(a.name)} ${n}`);
    for (let k = 0; k < n; k++) {
      const who = customer(a.name);
      jobs.push(call(a.name, who, usdc(a.price)).catch((e) => c.log(`payment to ${labelOf(a.name)} failed:`, (e as Error).message)));
    }
  }
  // wash trading: the summarizer owner's sybils pay its agent, and the indexers drop them
  if (sybils.length && rand() < 0.6 * share * 24) {
    jobs.push(call('summarizer.perp2ai.eth', sybils[Math.floor(rand() * sybils.length)], usdc(4)).catch(() => undefined));
    counts.push('sybil 1');
  }
  return { jobs, counts };
}

// ---------------------------------------------------------------------------------- Hedera top-ups

const MIN_HBAR = Number(process.env.PAYER_MIN_HBAR ?? 0.3);
const TOPUP_HBAR = Number(process.env.PAYER_TOPUP_HBAR ?? 1);
const MIN_TOKEN = usdc(Number(process.env.PAYER_MIN_USD ?? 200));
const TOPUP_TOKEN = usdc(Number(process.env.PAYER_TOPUP_USD ?? 1000));

async function topUp(exchange: ReturnType<typeof hederaPayer>) {
  const mirror = process.env.HEDERA_MIRROR_URL!;
  for (const p of payers) {
    const id = await accountIdOf(mirror, p.address);
    if (!id) {
      await exchange.hbar(p.address, TOPUP_HBAR);
      c.log(`created payer account for ${p.address}`);
      continue;
    }
    const r = await fetch(`${mirror}/api/v1/accounts/${id}`);
    const acct = (await r.json()) as { balance: { balance: number; tokens: { token_id: string; balance: number }[] } };
    if (acct.balance.balance / 1e8 < MIN_HBAR) await exchange.hbar(p.address, TOPUP_HBAR);
    const tok = acct.balance.tokens.find((t) => t.token_id === process.env.USDC_TOKEN_ID)?.balance ?? 0;
    if (BigInt(tok) < MIN_TOKEN) {
      await exchange.pay(p.address, c.dep.usdc, TOPUP_TOKEN);
      c.log(`topped up ${p.address} with ${formatUnits(TOPUP_TOKEN, 6)}`);
    }
  }
}

// ------------------------------------------------------------------------------------------- loops

c.log(`payers: ${payers.length} customers and ${sybils.length} sybils calling ${DEMO_AGENTS.length} agents over x402 (${MODE})`);
const start = await chainNow(c.pub);

if (hedera) {
  const exchange = hederaPayer({ network: c.chainId === 295 ? 'mainnet' : 'testnet', key: c.key, mirror: process.env.HEDERA_MIRROR_URL! });
  let lastTopUp = 0;
  await every(60_000, async () => {
    if (Date.now() - lastTopUp > 30 * 60_000) {
      lastTopUp = Date.now();
      await topUp(exchange).catch((e) => c.log('top-up failed:', (e as Error).message.split('\n')[0]));
    }
    const { jobs, counts } = round(1 / 1440, (Date.now() / 1000 - start) / 86_400, dayCurve(Date.now() / 1000));
    await Promise.all(jobs);
    if (counts.length) c.log(`paid calls: ${counts.join(', ')}`);
  });
} else {
  let lastHour = Math.floor(start / 3600);
  await every(1000, async () => {
    const now = await chainNow(c.pub);
    const hour = Math.floor(now / 3600);
    if (hour <= lastHour) return;
    lastHour = hour;
    const { jobs, counts } = round(1 / 24, (now - start) / 86_400);
    await Promise.all(jobs);
    c.log(`hour ${hour}: paid calls ${counts.join(', ')}`);
  });
}
