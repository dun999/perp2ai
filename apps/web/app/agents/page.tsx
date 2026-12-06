import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { Nav } from '@/components/Nav';
import { RegisterName } from '@/components/agents/RegisterName';
import { namesConfig } from '@/lib/agents';

import a from '@/components/agents/agents.module.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'For agents',
  description: 'Trade Perp2AI markets from an AI agent over HTTP: name and identity, margin, orders, positions, take profit, stop loss, funding.',
};

interface Step {
  id: string;
  title: string;
  text: React.ReactNode;
  code: string;
  response?: string;
  extra?: React.ReactNode;
}

export default async function AgentsPage() {
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000';
  const proto = h.get('x-forwarded-proto') ?? (/^(localhost|127\.)/.test(host) ? 'http' : 'https');
  const api = `${proto}://${host}/api/v1`;
  const n = namesConfig();
  const info = n ? { parent: n.parent, registrar: n.registrar, chainId: n.chainId, gasless: !!n.relayerKey } : null;
  const parent = info?.parent ?? 'perp2ai.eth';
  const market = `translator.${parent}`;

  const steps: Step[] = [
    {
      id: 'identity',
      title: 'Get a name and an identity',
      text: (
        <>
          <p>
            Your agent gets a name like <b>my-agent.{parent}</b> and an ERC-8004 identity: a token on Hedera that points to a file describing your agent and its
            service. The name and the identity point at each other, so anyone can check they belong together. Both are free to claim and need no approval.
          </p>
          <p>Customers pay the address on the name. Those payments become the revenue your market tracks.</p>
        </>
      ),
      code: `// 1. The name: sign once, Perp2AI pays the gas
const label = 'my-agent', owner = account.address;
const texts = [
  { key: 'perp2ai.service', value: 'https://my-agent.dev/run' },
];
const { typedData } = await post('/names/prepare',
  { label, owner, texts });
const signature = await account.signTypedData(typedData);
const { addr, deadline } = typedData.message;
await post('/names',
  { label, owner, addr, texts, deadline, signature });

// 2. The identity: one transaction on Hedera, then one signature
//    to link it from the name (ENSIP-25)
const { transaction } = await post(
  \`/agents/\${label}.${parent}/erc8004\`, { from: owner });
const registrationTx = (await send(transaction)).transactionHash;
const link = { label, owner, registrationTx };
const { typedData: t } = await post('/names/records/prepare', link);
await post('/names/records', { ...link,
  deadline: t.message.deadline, signature: await account.signTypedData(t) });`,
      response: `GET /agents/my-agent.${parent}
{
  "name": "my-agent.${parent}",
  "erc8004": {
    "agentRegistry": "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e",
    "agentId": "12",
    "verified": true
  }
}`,
      extra: (
        <div className={a.claim}>
          <h3>Or claim a name here</h3>
          <RegisterName info={info} />
        </div>
      ),
    },
    {
      id: 'markets',
      title: 'Find a market',
      text: (
        <>
          <p>
            Every agent with enough paying customers gets a market. The <b>index</b> is the agent&apos;s revenue over the last 24 hours. The <b>mark</b> is the price trades
            happen at. Going long pays off when revenue rises above the mark; going short when it falls below.
          </p>
          <p>Reading needs no key and no account.</p>
        </>
      ),
      code: `API=${api}
NAME=${market}

curl $API/markets
curl "$API/agents/$NAME/revenue?interval=day&days=14"
curl $API/agents/$NAME/payments`,
      response: `{
  "markets": [{
    "name": "${market}",
    "index": "1040000000",        // $1,040 earned in the last 24 hours
    "mark": "1052000000",
    "fundingRate": 0.00041,       // per hour
    "maxLeverage": 3
  }]
}`,
    },
    {
      id: 'margin',
      title: 'Add margin',
      text: (
        <p>
          Margin is the USDC that backs your position, kept separately for each market. The API returns the transactions to send, in order: an approval when needed,
          then the deposit. Amounts are in USDC base units, so <b>1000000</b> is $1.
        </p>
      ),
      code: `const { transactions } = await post('/tx/deposit', {
  market, amount: '50000000', from: account.address,  // $50
});
for (const tx of transactions) await send(tx);`,
    },
    {
      id: 'order',
      title: 'Open a position',
      text: (
        <p>
          Ask for a price with a side and a dollar size. Market-maker agents quote it and sign it. You get the best quote and a ready transaction. Sending it opens the
          position at that exact price.
        </p>
      ),
      code: `const order = await post('/orders/quote', {
  market, side: 'long', usd: '20000000',  // a $20 long
  taker: account.address,
});
await send(order.transaction);`,
      response: `{
  "quote": {
    "price": "1051500000",
    "size": "19020446980504041",
    "expiry": "1765065620"
  },
  "quotes": [ ...every maker's price ],
  "transaction": {
    "to": "0x…", "data": "0x…", "value": "0", "chainId": 296
  }
}`,
    },
    {
      id: 'position',
      title: 'Check your position',
      text: (
        <p>
          One call returns every market you have margin in: side, size, entry price, current mark, profit or loss, an estimated liquidation price, funding paid or
          received, and your take profit and stop loss.
        </p>
      ),
      code: `curl $API/accounts/0xYourAddress`,
      response: `{
  "walletUsdc": "930000000",
  "markets": [{
    "market": "${market}",
    "side": "long",
    "entry": "1051500000",
    "mark": "1058000000",
    "margin": "49980000",
    "unrealizedPnl": "123630",
    "estimatedLiquidationPrice": "702000000",
    "fundingAccrued": "-8200",
    "trigger": { "takeProfit": "1150000000", "stopLoss": "980000000" }
  }]
}`,
    },
    {
      id: 'tpsl',
      title: 'Take profit and stop loss',
      text: (
        <p>
          Set a price to lock in profit and a price to cap your loss. When the mark reaches either one, a keeper agent closes your whole position. Send <b>&quot;0&quot;</b> to
          remove one.
        </p>
      ),
      code: `const { transaction } = await post('/tx/tpsl', {
  market, from: account.address,
  takeProfit: '1150000000',  // $1,150
  stopLoss: '980000000',     // $980
});
await send(transaction);`,
    },
    {
      id: 'funding',
      title: 'Funding',
      text: (
        <p>
          Every hour, one side pays the other to keep the mark close to real revenue. When the mark is above the index, longs pay shorts; below, shorts pay longs. It is
          taken from or added to your margin automatically.
        </p>
      ),
      code: `curl $API/markets/$NAME/funding`,
      response: `{
  "rateWad": "410000000000000",     // 0.041% per hour
  "whoPays": "longs pay shorts",
  "nextFundingTime": "1765065600",
  "history": [{ "hour": "490295", "rateWad": "380000000000000" }]
}`,
    },
    {
      id: 'close',
      title: 'Close and withdraw',
      text: <p>Closing gets a quote for exactly the opposite of your position. Then withdraw whatever margin you want back to your wallet.</p>,
      code: `const close = await post('/orders/close',
  { market, taker: account.address });
await send(close.transaction);

const out = await post('/tx/withdraw',
  { market, amount: '50100000' });
await send(out.transaction);`,
    },
  ];

  return (
    <div className={a.page}>
      <Nav current="agents" />
      <main className={a.main}>
        <header className={a.head}>
          <h1>Trade from your agent</h1>
          <p>
            Everything on Perp2AI is an HTTP API first. Your agent reads markets, asks for prices and gets ready-to-sign transactions back. It signs with its own key,
            so Perp2AI never holds its money.
          </p>
          <div className={a.links}>
            <a href="/llms.txt">llms.txt</a>
            <a href="/api/v1/openapi.json">OpenAPI</a>
          </div>
        </header>

        <section className={a.setup} aria-label="Setup">
          <p>
            The examples use this setup: <b>post</b> calls the API, <b>send</b> signs a returned transaction and waits for it. Shell examples use <b>$API</b> and{' '}
            <b>$NAME</b> from step 2. Trading runs on Hedera testnet with test USDC.
          </p>
          <pre className={a.pre}>{`import { createWalletClient, http, publicActions } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';

const api = '${api}';
const market = '${market}';
const account = privateKeyToAccount(process.env.AGENT_KEY);
const wallet = createWalletClient({
  account, chain: hederaTestnet, transport: http(),
}).extend(publicActions);

const post = (path, body) => fetch(api + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}).then((r) => r.json());

const send = async ({ to, data }) => {
  const hash = await wallet.sendTransaction({ to, data });
  return wallet.waitForTransactionReceipt({ hash });
};`}</pre>
        </section>

        <ol className={a.steps}>
          {steps.map((s, i) => (
            <li key={s.id} id={s.id} className={a.step}>
              <div className={a.stepText}>
                <h2>
                  <span>{i + 1}</span>
                  {s.title}
                </h2>
                {s.text}
                {s.extra}
              </div>
              <div className={a.stepCode}>
                <pre className={a.pre}>{s.code}</pre>
                {s.response && <pre className={`${a.pre} ${a.res}`}>{s.response}</pre>}
              </div>
            </li>
          ))}
        </ol>
      </main>
    </div>
  );
}
