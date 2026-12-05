/**
 * Underlying agents: each sells a service over x402. Revenue, paid to the address in the agent's
 * ENS name, is what its market trades.
 *
 * Local: AGENT picks one demo agent, served at /v1/run on its own port.
 * Hedera: SERVE=research,codereview,... serves several from one process at /<label>/v1/run on
 * AGENT_PORT; PUBLIC_URL is where the outside world reaches them (written in their ENS records).
 */
import { DEMO_AGENTS, labelOf, requirements, usdc, type DemoAgent } from '@perp2ai/core';
import { ctx, MODE, argInt, paymentTimeout, verifierFor, TOKEN_NAME } from './lib/ctx';
import { json, serve, x402 } from './lib/http';

const serveList = (process.env.SERVE ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const agents: DemoAgent[] = serveList.length
  ? serveList.map((label) => {
      const a = DEMO_AGENTS.find((d) => labelOf(d.name) === label);
      if (!a) throw new Error(`unknown demo agent ${label}`);
      return a;
    })
  : [DEMO_AGENTS[argInt('AGENT', 0)]];
const single = agents.length === 1 && !serveList.length;
const port = argInt('AGENT_PORT', agents[0].port);
const c = ctx({ name: single ? agents[0].name : 'agents', keyIndex: agents[0].walletIndex, keyEnv: 'AGENT_KEY' });
const verifier = verifierFor(c);
const base = (process.env.PUBLIC_URL ?? `http://127.0.0.1:${port}`).replace(/\/$/, '');

interface Live {
  agent: DemoAgent;
  name: string;
  price: bigint;
  payTo: `0x${string}`;
}
const live = new Map<string, Live>();
for (const a of agents) {
  const name = single ? (process.env.AGENT_NAME ?? a.name) : a.name;
  const payTo = await c.names.addr(name);
  if (!payTo) throw new Error(`${name} has no address record`);
  live.set(labelOf(name), { agent: a, name, price: usdc(Number(single ? (process.env.AGENT_PRICE ?? a.price) : a.price)), payTo });
}

/** Each demo agent does a small but real piece of work. */
function work(label: string, input: string): unknown {
  const words = input.trim().split(/\s+/).filter(Boolean);
  switch (label) {
    case 'summarizer': {
      const sentences = input.split(/(?<=[.!?])\s+/).filter(Boolean);
      return { summary: sentences.slice(0, 2).join(' '), words: words.length };
    }
    case 'translator':
      return { translation: words.map((w) => w.split('').reverse().join('')).join(' '), from: 'en', to: 'xx' };
    case 'codereview':
      return { findings: words.filter((w) => /todo|fixme|any|eval/i.test(w)).map((w) => `check "${w}"`), verdict: 'ok' };
    default:
      return { report: `Research brief on "${words.slice(0, 6).join(' ')}"`, sources: Math.max(3, words.length % 9) };
  }
}

const describe = (l: Live, path: string) => ({ agent: l.name, service: l.agent.service, price: l.price.toString(), payTo: l.payTo, network: c.network, endpoint: `${base}${path}` });

serve(port, async (req) => {
  const url = new URL(req.url);
  const parts = url.pathname.split('/').filter(Boolean);
  if (req.method === 'GET' && parts.length === 0) {
    return json(single ? describe([...live.values()][0], '/v1/run') : { agents: [...live.entries()].map(([k, v]) => describe(v, `/${k}/v1/run`)) });
  }
  // /<label>/v1/run, or plain /v1/run when this process serves one agent
  const prefixed = live.has(parts[0]);
  const label = prefixed ? parts[0] : single ? [...live.keys()][0] : undefined;
  const rest = '/' + (prefixed ? parts.slice(1) : parts).join('/');
  const l = label ? live.get(label) : undefined;
  if (!l) return json({ error: 'not found' }, 404);
  const path = single ? '/v1/run' : `/${label}/v1/run`;
  if (req.method === 'GET' && rest === '/') return json(describe(l, path));
  if (rest !== '/v1/run') return json({ error: 'not found' }, 404);

  const gate = await x402(
    req,
    requirements({ price: l.price, payTo: l.payTo, asset: c.dep.usdc, network: c.network, timeoutSec: paymentTimeout(c), resource: `${base}${path}`, description: `${l.name}: ${l.agent.service}`, tokenName: TOKEN_NAME }),
    verifier,
  );
  if (!gate.paid) return gate.response;
  const body = req.method === 'POST' ? await req.text() : '';
  return json({ agent: l.name, result: work(label!, body || 'hello') }, 200, gate.header);
});

for (const l of live.values()) c.log(`${l.name} serving "${l.agent.service}" for ${Number(l.price) / 1e6} per call, paid to ${l.payTo} (${MODE})`);
c.log(`listening on :${port}${single ? '' : `, routes /<label>/v1/run`}`);
