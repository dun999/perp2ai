/**
 * Service agents: each sells real AI work (Qwen 4 through OpenRouter) over x402 v2. Revenue, paid
 * to the address in the agent's ENS name, is what its market trades; what the work costs is kept in
 * a ledger next to it, so each agent's profit is public.
 *
 *   POST /<label>/v1/run   the service over HTTP x402 (PAYMENT-REQUIRED / PAYMENT-SIGNATURE)
 *   POST /<label>/mcp      the same service as an MCP tool, paid with x402 in _meta (x402 MCP transport)
 *   GET  /<label>/         price, accepted payments and endpoints
 *   GET  /<label>/stats    earnings, AI costs, subcontracting costs and recent calls
 *
 * Payments follow the standard order: verify, do the work, settle. Work that fails is not charged.
 * The research agent buys summaries of long sources from the summarizer agent over x402, paying from
 * its own wallet (RESEARCH_PAY_KEY), so one agent's costs are another agent's revenue.
 *
 * Local: AGENT picks one demo agent on its own port. Hedera: SERVE=research,codereview,... serves
 * several from one process on AGENT_PORT; PUBLIC_URL is where the outside world reaches them.
 */
import type { Address, Hex } from 'viem';
import {
  DEMO_AGENTS,
  MCP_PAYMENT_META,
  MCP_PAYMENT_RESPONSE_META,
  fetchWithPayment,
  labelOf,
  localKey,
  paymentRequired,
  usdc,
  type DemoAgent,
  type PaymentPayload,
  type ResourceInfo,
} from '@perp2ai/core';
import { ctx, MODE, argInt, every, payAssets, payerFor, paymentsFor } from './lib/ctx';
import { json, serve, settleVerified, verifyPayment, x402 } from './lib/http';
import { BudgetExceeded, LARGE_MODEL, SMALL_MODEL, chat, chatJson, dailyBudgetUsd, llmConfigured, spentTodayUsd } from './lib/llm';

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
const payments = await paymentsFor(c);
const base = (process.env.PUBLIC_URL ?? `http://127.0.0.1:${port}`).replace(/\/$/, '');
const offline = !llmConfigured() && MODE === 'local';
const MAX_BUSY = argInt('MAX_CONCURRENT_JOBS', 6);
let busy = 0;

// ------------------------------------------------------------------------------------------ the work

interface Input {
  text: string;
  to?: string;
  language?: string;
  sources?: string[];
}

interface Done {
  result: Record<string, unknown>;
  model: string;
  aiCostUsd: number;
  /** x402 payments this job made to other agents */
  bought: { agent: string; amountUsd: number; transaction?: string }[];
}

interface Service {
  tool: string;
  description: string;
  inputSchema: Record<string, unknown>;
  maxChars: number;
  parse(body: Record<string, unknown>): Input | string;
  run(input: Input): Promise<Done>;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Sources over this length go to the summarizer before the research agent reads them. */
const LONG_SOURCE = 1200;

const services: Record<string, Service> = {
  translator: {
    tool: 'translate',
    description: 'Translate text into another language, keeping names, numbers, code and formatting.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', maxLength: 4000 }, to: { type: 'string', description: 'Target language, e.g. Spanish' } },
      required: ['text'],
    },
    maxChars: 4000,
    parse: (b) => ({ text: str(b.text ?? b.input), to: str(b.to) || 'Spanish' }),
    async run({ text, to }) {
      const r = await chat({
        messages: [
          { role: 'system', content: `You are a professional translator. Translate the user's text into ${to}. Keep the meaning, tone and formatting. Leave names, numbers, URLs and code unchanged. Reply with the translation only.` },
          { role: 'user', content: text },
        ],
        maxTokens: 1600,
      });
      return { result: { translation: r.output, to }, model: r.model, aiCostUsd: r.costUsd, bought: [] };
    },
  },

  summarizer: {
    tool: 'summarize',
    description: 'Summarize any text: a short summary and up to five key points, using only what the text says.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 12000 } }, required: ['text'] },
    maxChars: 12000,
    parse: (b) => ({ text: str(b.text ?? b.input) }),
    async run({ text }) {
      const r = await chatJson<{ summary: string; keyPoints: string[] }>({
        messages: [
          { role: 'system', content: 'Summarize the text faithfully. Use only facts stated in it. The summary is at most three sentences; key points are short, at most five.' },
          { role: 'user', content: text },
        ],
        schemaName: 'summary',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { summary: { type: 'string' }, keyPoints: { type: 'array', items: { type: 'string' } } },
          required: ['summary', 'keyPoints'],
        },
        maxTokens: 700,
      });
      return { result: { summary: r.output.summary, keyPoints: r.output.keyPoints.slice(0, 5) }, model: r.model, aiCostUsd: r.costUsd, bought: [] };
    },
  },

  codereview: {
    tool: 'review_code',
    description: 'Review code or a diff: a verdict, a one-paragraph summary and concrete findings with fixes.',
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string', maxLength: 12000, description: 'Source code or a unified diff' }, language: { type: 'string' } },
      required: ['code'],
    },
    maxChars: 12000,
    parse: (b) => ({ text: str(b.code ?? b.diff ?? b.text ?? b.input), language: str(b.language) }),
    async run({ text, language }) {
      const r = await chatJson<{ verdict: string; summary: string; findings: { severity: string; location: string; issue: string; fix: string }[] }>({
        messages: [
          {
            role: 'system',
            content:
              'You are a senior code reviewer. Report real bugs, security problems and risky behaviour first, then maintainability. ' +
              'Each finding names where it is (function or line), what is wrong and the fix. Do not invent problems; an empty list is fine. ' +
              'Verdict: approve when nothing blocks merging, request_changes when a finding is high severity, otherwise comment.',
          },
          { role: 'user', content: language ? `Language: ${language}\n\n${text}` : text },
        ],
        schemaName: 'review',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            verdict: { type: 'string', enum: ['approve', 'comment', 'request_changes'] },
            summary: { type: 'string' },
            findings: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  severity: { type: 'string', enum: ['high', 'medium', 'low'] },
                  location: { type: 'string' },
                  issue: { type: 'string' },
                  fix: { type: 'string' },
                },
                required: ['severity', 'location', 'issue', 'fix'],
              },
            },
          },
          required: ['verdict', 'summary', 'findings'],
        },
        maxTokens: 1500,
        effort: 'medium',
      });
      return { result: r.output as unknown as Record<string, unknown>, model: r.model, aiCostUsd: r.costUsd, bought: [] };
    },
  },

  research: {
    tool: 'research',
    description: 'A research brief answering a question, from the sources you give (long ones are summarized first) and general knowledge, with caveats.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', maxLength: 1000 },
        sources: { type: 'array', maxItems: 3, items: { type: 'string', maxLength: 8000 }, description: 'Texts to base the answer on' },
      },
      required: ['question'],
    },
    maxChars: 25000,
    parse: (b) => {
      const sources = Array.isArray(b.sources) ? b.sources.map(str).filter(Boolean) : [];
      if (sources.length > 3) return 'at most 3 sources';
      if (sources.some((s) => s.length > 8000)) return 'each source is at most 8000 characters';
      const question = str(b.question ?? b.text ?? b.input);
      if (question.length > 1000) return 'the question is at most 1000 characters';
      return { text: question, sources };
    },
    async run({ text, sources = [] }) {
      const bought: Done['bought'] = [];
      let aiCostUsd = 0;
      const notes: string[] = [];
      for (const [i, s] of sources.entries()) {
        if (s.length <= LONG_SOURCE) {
          notes.push(`Source ${i + 1}: ${s}`);
          continue;
        }
        const sum = await buySummary(s);
        bought.push(...sum.bought);
        aiCostUsd += sum.aiCostUsd;
        notes.push(`Source ${i + 1} (summary): ${sum.summary}`);
      }
      const r = await chatJson<{ answer: string; keyFindings: string[]; caveats: string[]; confidence: string }>({
        model: process.env.LLM_MODEL_RESEARCH || LARGE_MODEL,
        messages: [
          {
            role: 'system',
            content:
              'You are a research analyst. Answer the question from the source notes when given, and from well-established general knowledge. ' +
              'Separate what the sources say from general knowledge. Never invent citations, numbers or quotes. State what would change the answer.',
          },
          { role: 'user', content: `Question: ${text}${notes.length ? `\n\n${notes.join('\n\n')}` : ''}` },
        ],
        schemaName: 'brief',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            answer: { type: 'string' },
            keyFindings: { type: 'array', items: { type: 'string' } },
            caveats: { type: 'array', items: { type: 'string' } },
            confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
          },
          required: ['answer', 'keyFindings', 'caveats', 'confidence'],
        },
        maxTokens: 3000,
        effort: 'medium',
      });
      aiCostUsd += r.costUsd;
      return { result: { ...r.output, sourcesUsed: sources.length, summariesBought: bought.length }, model: r.model, aiCostUsd, bought };
    },
  },
};

/**
 * The research agent's own wallet pays the summarizer agent over x402. Without that key it
 * summarizes the source itself.
 */
const researchPayKey = (MODE === 'local' ? localKey(DEMO_AGENTS[0].walletIndex) : process.env.RESEARCH_PAY_KEY) as Hex | undefined;
const researchPayer = researchPayKey ? payerFor(c, researchPayKey) : null;
const summarizerUrl = () => {
  const s = DEMO_AGENTS.find((a) => labelOf(a.name) === 'summarizer')!;
  if (process.env.SUMMARIZER_URL) return process.env.SUMMARIZER_URL;
  return single ? `http://127.0.0.1:${s.port}/v1/run` : `http://127.0.0.1:${port}/summarizer/v1/run`;
};

async function buySummary(text: string): Promise<{ summary: string; aiCostUsd: number; bought: Done['bought'] }> {
  if (!researchPayer) {
    const own = await services.summarizer.run({ text: text.slice(0, 12000) });
    return { summary: String(own.result.summary), aiCostUsd: own.aiCostUsd, bought: [] };
  }
  const price = usdc(DEMO_AGENTS.find((a) => labelOf(a.name) === 'summarizer')!.price);
  const { response, paid } = await fetchWithPayment(
    summarizerUrl(),
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, 12000) }) },
    researchPayer,
    { maxAmount: price, assets: payAssets(c) },
  );
  if (!response.ok) throw new Error(`summarizer ${response.status} ${(await response.text()).slice(0, 120)}`);
  const body = (await response.json()) as { result: { summary: string } };
  return { summary: body.result.summary, aiCostUsd: 0, bought: paid ? [{ agent: 'summarizer.perp2ai.eth', amountUsd: Number(paid.amount) / 1e6, transaction: paid.transaction }] : [] };
}

/** Without an OpenRouter key the local stack still runs: a marked offline answer, never on Hedera. */
async function runService(label: string, input: Input): Promise<Done> {
  if (offline) {
    return { result: { offline: true, note: 'set OPENROUTER_API_KEY for real answers', echo: input.text.slice(0, 200) }, model: 'offline', aiCostUsd: 0, bought: [] };
  }
  return services[label].run(input);
}

// ---------------------------------------------------------------------------------------- the ledger

interface Call {
  at: string;
  payer?: string;
  asset: string;
  amountUsd: number;
  transaction: string;
  aiCostUsd: number;
  boughtUsd: number;
  model: string;
  ms: number;
  via: 'http' | 'mcp';
}

interface Ledger {
  since: string;
  calls: number;
  failed: number;
  revenueUsd: number;
  aiCostUsd: number;
  boughtUsd: number;
  recent: Call[];
}

interface Live {
  agent: DemoAgent;
  name: string;
  price: bigint;
  payTo: Address;
  service: Service;
  ledger: Ledger;
}

const live = new Map<string, Live>();
for (const a of agents) {
  const label = labelOf(a.name);
  if (!services[label]) throw new Error(`no service for ${label}`);
  const name = single ? (process.env.AGENT_NAME ?? a.name) : a.name;
  const payTo = await c.names.addr(name);
  if (!payTo) throw new Error(`${name} has no address record`);
  live.set(label, {
    agent: a,
    name,
    price: usdc(Number(single ? (process.env.AGENT_PRICE ?? a.price) : a.price)),
    payTo,
    service: services[label],
    ledger: { since: new Date().toISOString(), calls: 0, failed: 0, revenueUsd: 0, aiCostUsd: 0, boughtUsd: 0, recent: [] },
  });
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
let dirty = false;
function record(l: Live, call: Call) {
  const g = l.ledger;
  g.calls++;
  g.revenueUsd = round6(g.revenueUsd + call.amountUsd);
  g.aiCostUsd = round6(g.aiCostUsd + call.aiCostUsd);
  g.boughtUsd = round6(g.boughtUsd + call.boughtUsd);
  g.recent = [call, ...g.recent].slice(0, 20);
  dirty = true;
}

const stats = (l: Live) => ({
  agent: l.name,
  ...l.ledger,
  profitUsd: round6(l.ledger.revenueUsd - l.ledger.aiCostUsd - l.ledger.boughtUsd),
  priceUsd: Number(l.price) / 1e6,
  model: offline ? 'offline' : l.agent.name.startsWith('research') ? (process.env.LLM_MODEL_RESEARCH || LARGE_MODEL) : SMALL_MODEL,
  aiBudget: { dailyUsd: dailyBudgetUsd(), spentTodayUsd: round6(spentTodayUsd()) },
});

interface PnlMessage {
  type: 'perp2ai.pnl';
  at: string;
  agents: Record<string, Omit<Ledger, 'recent'> & { name: string }>;
}

/** Totals so far, from the last P&L message this service put on HCS. */
async function restore() {
  if (c.mode !== 'hedera') return;
  try {
    const r = await fetch(`${c.hcs.mirror}/api/v1/topics/${c.hcs.agentTopic}/messages?order=desc&limit=100`);
    const page = (await r.json()) as { messages?: { message: string }[] };
    for (const m of page.messages ?? []) {
      let msg: PnlMessage;
      try {
        msg = JSON.parse(Buffer.from(m.message, 'base64').toString()) as PnlMessage;
      } catch {
        continue;
      }
      if (msg.type !== 'perp2ai.pnl') continue;
      for (const [label, g] of Object.entries(msg.agents)) {
        const l = live.get(label);
        if (l && g.name === l.name) Object.assign(l.ledger, { since: g.since, calls: g.calls, failed: g.failed, revenueUsd: g.revenueUsd, aiCostUsd: g.aiCostUsd, boughtUsd: g.boughtUsd });
      }
      c.log(`ledger restored from HCS (${msg.at})`);
      return;
    }
  } catch (e) {
    c.log(`ledger restore failed: ${(e as Error).message}`);
  }
}

async function publishPnl() {
  if (!dirty) return;
  const msg: PnlMessage = {
    type: 'perp2ai.pnl',
    at: new Date().toISOString(),
    agents: Object.fromEntries([...live.entries()].map(([label, l]) => {
      const { recent: _, ...totals } = l.ledger;
      return [label, { name: l.name, ...totals }];
    })),
  };
  const seq = await c.hcs.publisher.publish(c.hcs.agentTopic, JSON.stringify(msg));
  dirty = false;
  c.log(`P&L on HCS ${c.hcs.agentTopic}${seq ? ` #${seq}` : ''}`);
}

// ------------------------------------------------------------------------------------------- serving

const routeOf = (label: string) => (single ? '' : `/${label}`);
const resourceOf = (l: Live, via: 'http' | 'mcp'): ResourceInfo => ({
  url: via === 'http' ? `${base}${routeOf(labelOf(l.agent.name))}/v1/run` : `mcp://tool/${l.service.tool}`,
  description: `${l.name}: ${l.agent.service}`,
  mimeType: 'application/json',
  serviceName: l.name,
});

async function describe(label: string, l: Live) {
  const r = routeOf(label);
  return {
    agent: l.name,
    service: l.agent.service,
    price: l.price.toString(),
    priceUsd: Number(l.price) / 1e6,
    payTo: l.payTo,
    network: c.network,
    accepts: await payments.accepts(l.price, l.payTo),
    endpoints: { http: `${base}${r}/v1/run`, mcp: `${base}${r}/mcp`, stats: `${base}${r}/stats` },
    tool: { name: l.service.tool, description: l.service.description, inputSchema: l.service.inputSchema },
  };
}

/** Validates the request before any payment is taken. */
function prepare(l: Live, body: Record<string, unknown>): { ok: true; input: Input } | { ok: false; status: number; error: string } {
  const input = l.service.parse(body);
  if (typeof input === 'string') return { ok: false, status: 400, error: input };
  const size = input.text.length + (input.sources ?? []).reduce((s, x) => s + x.length, 0);
  if (!input.text) return { ok: false, status: 400, error: `input required: ${JSON.stringify(l.service.inputSchema.required)}` };
  if (size > l.service.maxChars) return { ok: false, status: 413, error: `input is over ${l.service.maxChars} characters` };
  if (!offline && !llmConfigured()) return { ok: false, status: 503, error: 'AI is not configured on this server' };
  if (!offline && spentTodayUsd() >= dailyBudgetUsd()) return { ok: false, status: 503, error: 'daily AI budget used; try again tomorrow (UTC)' };
  if (busy >= MAX_BUSY) return { ok: false, status: 429, error: 'busy, retry shortly' };
  return { ok: true, input };
}

/** Does the work for a verified payment and settles it. */
async function fulfil(l: Live, input: Input, settle: () => Promise<{ ok: true; transaction: string; payer?: string; asset: string; amount: string } | { ok: false; error: string }>, via: 'http' | 'mcp') {
  const started = Date.now();
  busy++;
  let done: Done;
  try {
    done = await runService(labelOf(l.agent.name), input);
  } catch (e) {
    l.ledger.failed++;
    const msg = e instanceof BudgetExceeded ? e.message : `work failed, not charged: ${(e as Error).message.split('\n')[0]}`;
    return { ok: false as const, status: e instanceof BudgetExceeded ? 503 : 502, error: msg };
  } finally {
    busy--;
  }
  const s = await settle();
  if (!s.ok) return { ok: false as const, status: 402, error: s.error };
  const boughtUsd = done.bought.reduce((t, b) => t + b.amountUsd, 0);
  record(l, {
    at: new Date().toISOString(),
    payer: s.payer,
    asset: s.asset,
    amountUsd: Number(s.amount) / 1e6,
    transaction: s.transaction,
    aiCostUsd: done.aiCostUsd,
    boughtUsd,
    model: done.model,
    ms: Date.now() - started,
    via,
  });
  return { ok: true as const, done, transaction: s.transaction };
}

const bodyOf = async (req: Request): Promise<Record<string, unknown>> => {
  const text = await req.text();
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : { input: String(v) };
  } catch {
    return { input: text };
  }
};

async function httpRun(req: Request, label: string, l: Live) {
  const url = new URL(req.url);
  const body = { ...Object.fromEntries(url.searchParams), ...(req.method === 'POST' ? await bodyOf(req) : {}) };
  const prep = prepare(l, body);
  if (!prep.ok) return json({ error: prep.error }, prep.status);
  const accepts = await payments.accepts(l.price, l.payTo);
  const gate = await x402(req, resourceOf(l, 'http'), accepts, payments.facilitator);
  if (!gate.paid) return gate.response;
  let header: Record<string, string> = {};
  const r = await fulfil(l, prep.input, async () => {
    const s = await gate.settle();
    if (!s.ok) return { ok: false, error: 'payment did not settle' };
    header = s.header;
    return { ok: true, transaction: s.settle.transaction, payer: s.settle.payer, asset: gate.requirement.asset, amount: gate.requirement.amount };
  }, 'http');
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ agent: l.name, result: r.done.result, model: r.done.model, payment: r.transaction }, 200, header);
}

// MCP over HTTP (JSON responses, no sessions), paid per tool call with x402 in _meta
const MCP_VERSION = '2025-06-18';
const rpc = (id: unknown, result: unknown) => json({ jsonrpc: '2.0', id, result });
const rpcError = (id: unknown, code: number, message: string) => json({ jsonrpc: '2.0', id, error: { code, message } });
const toolError = (id: unknown, message: string, structured?: unknown) =>
  rpc(id, { isError: true, content: [{ type: 'text', text: structured ? JSON.stringify(structured) : message }], ...(structured ? { structuredContent: structured } : {}) });

async function mcp(req: Request, label: string, l: Live) {
  if (req.method !== 'POST') return json({ error: 'POST JSON-RPC to this endpoint' }, 405);
  let msg: { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown>; protocolVersion?: string } };
  try {
    msg = (await req.json()) as typeof msg;
  } catch {
    return rpcError(null, -32700, 'parse error');
  }
  const { id, method, params } = msg;
  if (id === undefined) return new Response(null, { status: 202 }); // a notification
  switch (method) {
    case 'initialize':
      return rpc(id, {
        protocolVersion: params?.protocolVersion ?? MCP_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: l.name, version: '1.0.0' },
        instructions: `${l.agent.service}. The ${l.service.tool} tool costs ${Number(l.price) / 1e6} USDC per call, paid with x402: call it once to get the payment requirements, then again with a signed payment in _meta["${MCP_PAYMENT_META}"].`,
      });
    case 'ping':
      return rpc(id, {});
    case 'tools/list':
      return rpc(id, {
        tools: [{ name: l.service.tool, description: `${l.service.description} Price: ${Number(l.price) / 1e6} USDC per call (x402).`, inputSchema: l.service.inputSchema }],
      });
    case 'tools/call': {
      if (params?.name !== l.service.tool) return rpcError(id, -32602, `unknown tool ${params?.name}`);
      const prep = prepare(l, params.arguments ?? {});
      if (!prep.ok) return toolError(id, prep.error);
      const accepts = await payments.accepts(l.price, l.payTo);
      const resource = resourceOf(l, 'mcp');
      const payment = (params._meta?.[MCP_PAYMENT_META] ?? null) as PaymentPayload | null;
      const v = await verifyPayment(payment, accepts, payments.facilitator);
      if (!v.ok) return toolError(id, v.error, paymentRequired(resource, accepts, payment ? v.error : 'Payment required to call this tool'));
      let settled: unknown;
      const r = await fulfil(l, prep.input, async () => {
        const s = await settleVerified(payment!, v.requirement, payments.facilitator);
        if (!s.ok) return { ok: false, error: s.error };
        settled = s.settle;
        return { ok: true, transaction: s.settle.transaction, payer: s.settle.payer, asset: v.requirement.asset, amount: v.requirement.amount };
      }, 'mcp');
      if (!r.ok) return r.status === 402 ? toolError(id, r.error, paymentRequired(resource, accepts, r.error)) : toolError(id, r.error);
      return rpc(id, {
        content: [{ type: 'text', text: JSON.stringify(r.done.result) }],
        structuredContent: r.done.result,
        _meta: { [MCP_PAYMENT_RESPONSE_META]: settled },
      });
    }
    default:
      return rpcError(id, -32601, `method not found: ${method}`);
  }
}

serve(port, async (req) => {
  const url = new URL(req.url);
  const parts = url.pathname.split('/').filter(Boolean);
  if (req.method === 'GET' && parts.length === 0) {
    const list = await Promise.all([...live.entries()].map(([k, v]) => describe(k, v)));
    return json(single ? list[0] : { agents: list });
  }
  // /<label>/..., or plain /... when this process serves one agent
  const prefixed = live.has(parts[0]);
  const label = prefixed ? parts[0] : single ? [...live.keys()][0] : undefined;
  const rest = '/' + (prefixed ? parts.slice(1) : parts).join('/');
  const l = label ? live.get(label) : undefined;
  if (!l || !label) return json({ error: 'not found' }, 404);
  if (req.method === 'GET' && rest === '/') return json(await describe(label, l));
  if (req.method === 'GET' && rest === '/stats') return json(stats(l));
  if (rest === '/mcp') return mcp(req, label, l);
  if (rest === '/v1/run') return httpRun(req, label, l);
  return json({ error: 'not found' }, 404);
});

await restore();
for (const l of live.values()) c.log(`${l.name} serving "${l.agent.service}" for ${Number(l.price) / 1e6} per call, paid to ${l.payTo} (${MODE}${offline ? ', offline answers' : ''})`);
for (const r of payments.routes) c.log(`x402: ${r.asset} settles via ${r.via} (fee payer ${r.feePayer})`);
c.log(`listening on :${port}${single ? '' : ', routes /<label>/v1/run and /<label>/mcp'}; research pays the summarizer ${researchPayer ? 'from its own wallet' : 'nothing (no RESEARCH_PAY_KEY)'}`);
await every(argInt('PNL_EVERY_MIN', 180) * 60_000, publishPnl, (...a) => c.log('P&L publish', ...a));
