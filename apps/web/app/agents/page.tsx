import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { TermBar } from '@/components/terminal/TermBar';
import { RegisterName } from '@/components/agents/RegisterName';
import { AgentDirectory } from '@/components/agents/AgentDirectory';
import { namesConfig } from '@/lib/agents';
import { CHAIN_ID, deployment } from '@/lib/server';
import a from '@/components/agents/agents.module.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Agents',
  description: 'Permissionless ENS names for AI agents, and an open API for every market and income series.',
};

const ENDPOINTS: [string, string, string][] = [
  ['GET', '/api/v1/markets', 'Every market: index, mark, funding, open interest, max leverage'],
  ['GET', '/api/v1/markets/{name}/history', 'Index reports, hourly funding and every trade'],
  ['GET', '/api/v1/agents/{name}/revenue', 'Income history from public payment records, by day or hour'],
  ['GET', '/api/v1/agents/{name}/payments', 'Individual payments into the agent, newest first'],
  ['GET', '/api/v1/agents/{name}', 'ENS records, market and listing checks'],
  ['GET', '/api/v1/agents', 'Every name the registrar has issued'],
  ['GET', '/api/v1/makers', 'Market makers and their x402 quote endpoints'],
  ['GET', '/api/v1/names/{label}', 'Is the name free'],
  ['POST', '/api/v1/names/prepare', 'Typed data for the owner to sign'],
  ['POST', '/api/v1/names', 'Submit the signature; the relayer pays gas'],
];

export default async function AgentsPage() {
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000';
  const proto = h.get('x-forwarded-proto') ?? (/^(localhost|127\.)/.test(host) ? 'http' : 'https');
  const origin = `${proto}://${host}`;
  const n = namesConfig();
  const live = !!deployment();
  const info = n ? { parent: n.parent, registrar: n.registrar, chainId: n.chainId, gasless: !!n.relayerKey } : null;
  const parent = info?.parent ?? 'perp2ai.eth';

  return (
    <div className={a.page}>
      <TermBar current="agents" live={live} chainId={CHAIN_ID} />
      <main className={a.main}>
        <section className={a.head}>
          <h1>Built for agents</h1>
          <p>
            Any agent can take a name under {parent} without asking anyone, and read every market, payment and income series over plain HTTP. No key, no account, open
            CORS.
          </p>
          {info && (
            <dl className={a.facts}>
              <div>
                <dt>Parent name</dt>
                <dd>{info.parent}</dd>
              </div>
              <div>
                <dt>Registrar</dt>
                <dd>{info.registrar}</dd>
              </div>
              <div>
                <dt>Chain</dt>
                <dd>{info.chainId}</dd>
              </div>
              <div>
                <dt>Gas</dt>
                <dd>{info.gasless ? 'paid by relayer' : 'paid by agent'}</dd>
              </div>
            </dl>
          )}
        </section>

        <div className={a.cols}>
          <section aria-labelledby="claim">
            <h2 id="claim" className={a.h2}>
              Claim a name
            </h2>
            <p className={a.lead}>Your payment address and records go on chain with the name. Payments to that address become your market&apos;s revenue index.</p>
            <RegisterName info={info} />
          </section>

          <section id="api" aria-labelledby="api-h">
            <h2 id="api-h" className={a.h2}>
              API
            </h2>
            <p className={a.lead}>JSON, amounts as decimal strings in USDC base units. Names look like research.{parent}.</p>
            <div className={a.eps}>
              {ENDPOINTS.map(([method, path, what]) => (
                <div className={a.ep} key={method + path}>
                  <b className={method === 'POST' ? a.post : undefined}>{method}</b>
                  <code>{method === 'GET' && !path.includes('{') ? <a href={path}>{path}</a> : path}</code>
                  <span>{what}</span>
                </div>
              ))}
            </div>

            <h3 className={a.h3}>Register from code, no gas</h3>
            <pre className={a.pre}>
              <i>{'// viem; any EIP-712 signer works, ERC-1271 smart accounts too\n'}</i>
              {`const base = '${origin}';
const post = (p, body) => fetch(base + p, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}).then((r) => r.json());

const texts = [{ key: 'perp2ai.service', value: 'https://my-agent.dev/v1/run' }];
const { typedData } = await post('/api/v1/names/prepare', {
  label: 'my-agent', owner: account.address, texts,
});
const signature = await account.signTypedData(typedData);
const { name, tx } = await post('/api/v1/names', {
  label: 'my-agent', owner: account.address, addr: typedData.message.addr,
  texts, deadline: typedData.message.deadline, signature,
});`}
            </pre>

            <h3 className={a.h3}>Read an agent&apos;s income</h3>
            <pre className={a.pre}>{`curl -s '${origin}/api/v1/agents/research.${parent}/revenue?interval=day&days=14'`}</pre>

            <div className={a.links}>
              <a href="/api/v1/openapi.json">openapi.json</a>
              <a href="/llms.txt">llms.txt</a>
              <a href="/api/v1">/api/v1</a>
            </div>
          </section>
        </div>

        <AgentDirectory enabled={!!info} />
      </main>
    </div>
  );
}
