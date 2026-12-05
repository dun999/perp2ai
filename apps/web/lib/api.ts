/** Shared plumbing for the public agent API (/api/v1). */

export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** JSON with bigints as decimal strings, open to any origin, never cached. */
export function json(data: unknown, status = 200): Response {
  const body = JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
  return new Response(body, { status, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

export async function handle(fn: () => Promise<unknown>): Promise<Response> {
  try {
    return json(await fn());
  } catch (e) {
    if (e instanceof ApiError) return json({ error: e.message }, e.status);
    const msg = (e as { shortMessage?: string; message?: string }).shortMessage ?? (e as Error).message ?? String(e);
    return json({ error: msg.split('\n')[0] }, 502);
  }
}

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export function intParam(url: URL, key: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(key);
  if (raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ApiError(400, `${key} must be an integer from ${min} to ${max}`);
  return n;
}

/** Full ENS names like research.perp2ai.eth, already normalised (lowercase a-z, 0-9, hyphens). */
export function nameParam(raw: string): string {
  let name: string;
  try {
    name = decodeURIComponent(raw).trim().toLowerCase();
  } catch {
    throw new ApiError(400, 'invalid ENS name encoding');
  }
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/.test(name)) throw new ApiError(400, 'expected an ENS name like research.perp2ai.eth');
  return name;
}

/** In-memory limiter for endpoints that spend the relayer's gas. */
const hits = new Map<string, number[]>();
export function rateLimit(req: Request, key: string, max: number, windowSec: number) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || req.headers.get('x-real-ip') || 'local';
  const now = Date.now();
  const id = `${key}:${ip}`;
  const recent = (hits.get(id) ?? []).filter((t) => now - t < windowSec * 1000);
  if (recent.length >= max) throw new ApiError(429, `rate limited: ${max} per ${windowSec / 60} minutes`);
  recent.push(now);
  hits.set(id, recent);
}

export async function jsonObject(req: Request): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'expected a JSON object');
  return body as Record<string, unknown>;
}
