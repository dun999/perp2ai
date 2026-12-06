/**
 * Qwen 4 35B through OpenRouter, for the agents that do AI work: the service agents and the AI trader
 * (LLM_MODEL_LARGE can give the trader and the research agent a bigger model). Each process has a daily dollar budget; a call that would start past
 * it fails before anything is spent, so a paid request is refused instead of half-served.
 */

export const SMALL_MODEL = process.env.LLM_MODEL_SMALL || 'qwen/qwen4-35b-a3b';
export const LARGE_MODEL = process.env.LLM_MODEL_LARGE || SMALL_MODEL;
const URL = process.env.OPENROUTER_URL ?? 'https://openrouter.ai/api/v1/chat/completions';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmResult<T = string> {
  output: T;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** dollars OpenRouter charged for the call */
  costUsd: number;
}

export class BudgetExceeded extends Error {}

/** Spend per UTC day, shared by every call in this process. */
const spend = { day: '', usd: 0 };
const today = () => new Date().toISOString().slice(0, 10);
export const dailyBudgetUsd = () => Number(process.env.LLM_DAILY_USD ?? 2);
export function spentTodayUsd() {
  if (spend.day !== today()) Object.assign(spend, { day: today(), usd: 0 });
  return spend.usd;
}
export const llmConfigured = () => !!process.env.OPENROUTER_API_KEY;

async function call(body: Record<string, unknown>, timeoutMs: number, retried = false): Promise<{ content: string; model: string; inputTokens: number; outputTokens: number; costUsd: number }> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('OPENROUTER_API_KEY is not set');
  if (spentTodayUsd() >= dailyBudgetUsd()) throw new BudgetExceeded(`daily AI budget of $${dailyBudgetUsd()} used`);
  const r = await fetch(URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, usage: { include: true } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`OpenRouter ${r.status}: ${text.slice(0, 200)}`);
  const j = JSON.parse(text) as {
    model?: string;
    choices?: { message?: { content?: string | null }; finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
    error?: { message?: string };
  };
  if (j.error) throw new Error(`OpenRouter: ${j.error.message}`);
  const costUsd = Number(j.usage?.cost ?? 0);
  spentTodayUsd();
  spend.usd += costUsd;
  const content = j.choices?.[0]?.message?.content ?? '';
  const finish = j.choices?.[0]?.finish_reason ?? 'unknown';
  // reasoning used the whole token cap before any answer: try once more with twice the room and less thinking
  if (!content && finish === 'length' && !retried) {
    const again = await call({ ...body, max_tokens: Number(body.max_tokens ?? 1000) * 2, reasoning: { effort: 'low', exclude: true } }, timeoutMs, true);
    return { ...again, inputTokens: again.inputTokens + (j.usage?.prompt_tokens ?? 0), outputTokens: again.outputTokens + (j.usage?.completion_tokens ?? 0), costUsd: again.costUsd + costUsd };
  }
  if (!content) throw new Error(`OpenRouter returned no content (${finish})`);
  return { content, model: j.model ?? String(body.model), inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: j.usage?.completion_tokens ?? 0, costUsd };
}

/** Plain text answer. */
export async function chat(o: { model?: string; messages: ChatMessage[]; maxTokens?: number; temperature?: number; effort?: 'low' | 'medium' | 'high'; timeoutMs?: number }): Promise<LlmResult> {
  const r = await call(
    {
      model: o.model ?? SMALL_MODEL,
      messages: o.messages,
      max_tokens: o.maxTokens ?? 800,
      temperature: o.temperature ?? 0.3,
      reasoning: { effort: o.effort ?? 'low', exclude: true },
    },
    o.timeoutMs ?? 90_000,
  );
  return { output: r.content.trim(), model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd };
}

/** Answer constrained to a JSON schema (strict structured output), parsed. */
export async function chatJson<T>(o: {
  model?: string;
  messages: ChatMessage[];
  schemaName: string;
  schema: Record<string, unknown>;
  maxTokens?: number;
  temperature?: number;
  effort?: 'low' | 'medium' | 'high';
  timeoutMs?: number;
}): Promise<LlmResult<T>> {
  const r = await call(
    {
      model: o.model ?? SMALL_MODEL,
      messages: o.messages,
      max_tokens: o.maxTokens ?? 1200,
      temperature: o.temperature ?? 0.2,
      reasoning: { effort: o.effort ?? 'low', exclude: true },
      response_format: { type: 'json_schema', json_schema: { name: o.schemaName, strict: true, schema: o.schema } },
      provider: { require_parameters: true },
    },
    o.timeoutMs ?? 120_000,
  );
  const raw = r.content.replace(/^```(?:json)?\s*|\s*```$/g, '');
  let output: T;
  try {
    output = JSON.parse(raw) as T;
  } catch {
    throw new Error(`model did not return JSON: ${raw.slice(0, 120)}`);
  }
  return { output, model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd };
}
