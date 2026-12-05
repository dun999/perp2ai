/**
 * Underlying agent: sells a service over x402. Its revenue, paid to the address in its ENS name,
 * is what the market trades. AGENT picks one of the demo agents (local) or set AGENT_NAME,
 * AGENT_PORT and AGENT_PRICE (Hedera).
 */
import { DEMO_AGENTS, PaymentVerifier, labelOf, requirements, usdc } from '@perp2ai/core';
import { ctx, MODE, argInt } from './lib/ctx';
import { json, serve, x402 } from './lib/http';

const demo = DEMO_AGENTS[argInt('AGENT', 0)];
const name = process.env.AGENT_NAME ?? demo.name;
const port = argInt('AGENT_PORT', demo.port);
const price = usdc(Number(process.env.AGENT_PRICE ?? demo.price));
const c = ctx({ name, keyIndex: demo.walletIndex, keyEnv: 'AGENT_KEY' });

const payTo = await c.names.addr(name);
if (!payTo) throw new Error(`${name} has no address record`);
const verifier = new PaymentVerifier(c.pub);

/** Each demo agent does a small but real piece of work. */
function work(input: string): unknown {
  const words = input.trim().split(/\s+/).filter(Boolean);
  switch (labelOf(name)) {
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

serve(port, async (req) => {
  const url = new URL(req.url);
  if (req.method === 'GET' && url.pathname === '/') {
    return json({ agent: name, service: demo.service, price: price.toString(), payTo, network: c.network });
  }
  if (url.pathname !== '/v1/run') return json({ error: 'not found' }, 404);

  const gate = await x402(
    req,
    requirements({ price, payTo, asset: c.dep.usdc, network: c.network, timeoutSec: c.mode === 'local' ? 4 * 3600 : 300, resource: `http://127.0.0.1:${port}/v1/run`, description: `${name}: ${demo.service}` }),
    verifier,
  );
  if (!gate.paid) return gate.response;
  const body = req.method === 'POST' ? await req.text() : '';
  return json({ agent: name, result: work(body || 'hello') }, 200, gate.header);
});

c.log(`${name} serving "${demo.service}" on :${port} for ${Number(price) / 1e6} USDC per call, paid to ${payTo} (${MODE})`);
