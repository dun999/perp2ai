/**
 * The agents' customers: payers call the underlying agents' services over x402 and pay per call, at
 * each demo agent's rate, while the summarizer owner's sybils keep trying to pump its index.
 *
 * Local: every simulated hour, real USDC transfers on the local chain.
 * Hedera: real time, a tick a minute. Each call is a standard x402 v2 payment: the payer signs a token
 * transfer and the agent's facilitator submits it and pays the fee. Payer keys come from PAYER_SEED; an
 * exchange account (EXCHANGE_KEY) funded them and tops them up, so they count as outside payers.
 * Calls carry real tasks (text to translate or summarize, code to review, questions to research).
 */
import { formatUnits, type Hex } from 'viem';
import { DEMO_AGENTS, RECORDS, ROLES, deriveKey, evmPayer, fetchWithPayment, labelOf, localKey, usdc, type Payer } from '@perp2ai/core';
import { accountIdOf, hederaNetworkOf, hederaPayer } from '@perp2ai/core/node';
import { ctx, every, chainNow, poisson, rng, walletFor, MODE, payerFor, payAssets, argInt, type Ctx } from './lib/ctx';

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

/** Real work for each agent: what its customers send. */
const TASKS: Record<string, Record<string, unknown>[]> = {
  translator: [
    { text: 'The deployment finished at 14:05 UTC. All 14 services are healthy and the index updated twice.', to: 'Spanish' },
    { text: 'Please confirm the invoice total of 1,240.50 USD before Friday. The PDF is attached.', to: 'French' },
    { text: 'Funding is paid every hour. If the mark is above the index, longs pay shorts.', to: 'Indonesian' },
    { text: 'Our API returns 402 Payment Required until the request carries a valid payment signature.', to: 'Japanese' },
    { text: 'Thanks for reporting the bug. A fix ships in version 2.3.1 next week.', to: 'German' },
  ],
  summarizer: [
    { text: 'Perpetual futures are derivatives with no expiry. To keep their price near the underlying asset, they use a funding rate: when the perpetual trades above the index, traders who are long pay those who are short, and the reverse when it trades below. The rate is usually charged every eight hours on centralized exchanges and every hour on many on-chain venues. Because funding is paid between traders, the exchange takes no side. Large and persistent funding can signal crowded positioning, and arbitrageurs often hold a spot position against the perpetual to earn it.' },
    { text: 'The Hedera Consensus Service lets applications submit messages to a topic and receive a consensus timestamp and ordering from the network. Messages are cheap to submit and are visible to anyone through mirror nodes, which makes the service useful for audit logs, oracle reports and coordination between independent parties. A topic can require a submit key, so only approved accounts can post, while reading stays public. Applications typically verify message content off chain and use the ordering to settle disputes about what happened first.' },
    { text: 'In the third quarter the support team closed 4,812 tickets, up 18 percent from the second quarter, while median first response time fell from 6.1 hours to 3.4 hours after the new triage rota started in July. Customer satisfaction rose to 91 percent. Two problems remain: billing questions still take three times longer than other categories, and weekend coverage depends on two people. The team proposes a billing runbook and one more weekend hire.' },
    { text: 'ENS names resolve through resolvers that return records such as addresses, text and data. Newer versions of ENS let each name have its own registry for subnames, and resolvers can give different accounts permission to edit different records. For AI agents this means one name can publish where to reach the agent, how it wants to be paid and which accounts it operates, while the owner can let an operator update only specific records.' },
  ],
  codereview: [
    { language: 'typescript', code: 'export async function getUser(id: string) {\n  const res = await fetch(`/api/users/${id}`);\n  const data = await res.json();\n  return data.user.name;\n}\n' },
    { language: 'python', code: 'def average(xs):\n    total = 0\n    for x in xs:\n        total += x\n    return total / len(xs)\n\nprint(average([]))\n' },
    { language: 'solidity', code: 'function withdraw(uint256 amount) external {\n    require(balances[msg.sender] >= amount);\n    (bool ok, ) = msg.sender.call{value: amount}("");\n    require(ok);\n    balances[msg.sender] -= amount;\n}\n' },
    { language: 'javascript', code: 'app.get("/file", (req, res) => {\n  const p = path.join(__dirname, "uploads", req.query.name);\n  res.sendFile(p);\n});\n' },
    { language: 'go', code: 'func parsePort(s string) int {\n\tp, _ := strconv.Atoi(s)\n\treturn p\n}\n' },
  ],
  research: [
    { question: 'What makes a funding rate mechanism stable for a thinly traded perpetual market, and what can go wrong?' },
    { question: 'How should an AI agent decide whether a paid API is worth calling again?', sources: ['Usage logs for the last 30 days show 1,200 calls to the summarization API at 0.80 USD each. 7 percent of responses were retried by users because they missed key facts. Average latency was 2.1 seconds. A competing service charges 0.50 USD with 4.0 seconds latency and an unknown retry rate.'] },
    { question: 'What are the main risks of using on-chain revenue as an index for a derivatives market?', sources: ['Revenue can be inflated by the owner paying their own agent through fresh wallets (wash payments). Indexers can drop payers funded by the owner, cap any single payer at 10 percent of the total, and require a minimum number of distinct payers. Open interest can be capped relative to daily revenue so that faking revenue costs more than the profit a manipulator could make on a position.'] },
    { question: 'Should a small software team move its nightly batch jobs to a queue-based architecture?' },
  ],
};

const pickTask = (agent: string) => {
  const list = TASKS[labelOf(agent)] ?? [{ text: 'hello' }];
  return list[Math.floor(rand() * list.length)];
};

const assets = payAssets(c);
async function call(name: string, who: Payer, max: bigint) {
  const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pickTask(name)) };
  const { response, paid } = await fetchWithPayment(endpoints.get(name)!, init, who, { maxAmount: max, assets });
  if (hedera && paid?.transaction) c.log(`settled ${formatUnits(paid.amount, 6)} ${paid.asset} for ${name}: ${paid.transaction}`);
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

// x402 facilitators pay the fees, so payers need HBAR only to exist
const MIN_HBAR = Number(process.env.PAYER_MIN_HBAR ?? 0);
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
    if (MIN_HBAR > 0 && acct.balance.balance / 1e8 < MIN_HBAR) await exchange.hbar(p.address, TOPUP_HBAR);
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
  const exchange = hederaPayer({ network: hederaNetworkOf(c.chainId), key: c.key, mirror: process.env.HEDERA_MIRROR_URL! });
  let lastTopUp = 0;
  await every(60_000, async () => {
    if (Date.now() - lastTopUp > 30 * 60_000) {
      lastTopUp = Date.now();
      await topUp(exchange).catch((e) => c.log('top-up failed:', (e as Error).message.split('\n')[0]));
    }
    const { jobs, counts } = round(1 / 1440, (Date.now() / 1000 - start) / 86_400, dayCurve(Date.now() / 1000));
    await Promise.all(jobs);
    if (counts.length) c.log(`attempted calls: ${counts.join(', ')}`);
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
    c.log(`hour ${hour}: attempted calls ${counts.join(', ')}`);
  });
}
