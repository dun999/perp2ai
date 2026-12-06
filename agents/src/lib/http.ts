import { createServer } from 'node:http';
import {
  PAYMENT_HEADER,
  PAYMENT_REQUIRED_HEADER,
  PAYMENT_RESPONSE_HEADER,
  decodeX402,
  encodeX402,
  matchRequirement,
  paymentRequired,
  type Facilitator,
  type PaymentPayload,
  type PaymentRequirements,
  type ResourceInfo,
  type SettleResponse,
} from '@perp2ai/core';

export type Handler = (req: Request) => Promise<Response>;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': `content-type, ${PAYMENT_HEADER}, X-PAYMENT, mcp-protocol-version, mcp-session-id`,
  'access-control-expose-headers': `${PAYMENT_REQUIRED_HEADER}, ${PAYMENT_RESPONSE_HEADER}`,
};

/** Minimal fetch-style HTTP server on node:http. */
export function serve(port: number, handler: Handler) {
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      const request = new Request(`http://127.0.0.1:${port}${req.url}`, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
      });
      const r = req.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await handler(request);
      res.writeHead(r.status, { ...CORS, ...Object.fromEntries(r.headers) });
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: (e as Error).message }));
    }
  });
  // containers set BIND_HOST=0.0.0.0 so a reverse proxy can reach the agent
  server.listen(port, process.env.BIND_HOST ?? '127.0.0.1');
  return server;
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** Decodes a PAYMENT-SIGNATURE (or legacy X-PAYMENT) header. */
export function readPayment(req: Request): PaymentPayload | null | 'malformed' {
  const raw = req.headers.get(PAYMENT_HEADER) ?? req.headers.get('X-PAYMENT');
  if (!raw) return null;
  try {
    return decodeX402<PaymentPayload>(raw);
  } catch {
    return 'malformed';
  }
}

/** Checks a payment against the requirements it must answer, without moving money. */
export async function verifyPayment(
  payment: PaymentPayload | null,
  accepts: PaymentRequirements[],
  facilitator: Facilitator,
): Promise<{ ok: true; requirement: PaymentRequirements; payer?: string } | { ok: false; error: string }> {
  if (!payment) return { ok: false, error: `${PAYMENT_HEADER} header is required` };
  if (payment.x402Version !== 2) return { ok: false, error: 'x402Version 2 required' };
  const requirement = matchRequirement(accepts, payment);
  if (!requirement) return { ok: false, error: 'payment does not match any accepted requirement' };
  try {
    const v = await facilitator.verify(payment, requirement);
    return v.isValid ? { ok: true, requirement, payer: v.payer } : { ok: false, error: v.invalidReason ?? 'invalid payment' };
  } catch (e) {
    return { ok: false, error: `facilitator unavailable: ${(e as Error).message.split('\n')[0]}` };
  }
}

/** Settles a verified payment. */
export async function settleVerified(payment: PaymentPayload, requirement: PaymentRequirements, facilitator: Facilitator): Promise<{ ok: true; settle: SettleResponse } | { ok: false; error: string }> {
  try {
    const settle = await facilitator.settle(payment, requirement);
    return settle.success ? { ok: true, settle } : { ok: false, error: settle.errorReason ?? 'settlement failed' };
  } catch (e) {
    return { ok: false, error: `facilitator unavailable: ${(e as Error).message.split('\n')[0]}` };
  }
}

/** A 402 response carrying the requirements in the PAYMENT-REQUIRED header and the body. */
export function paymentRequiredResponse(resource: ResourceInfo, accepts: PaymentRequirements[], error?: string) {
  const body = paymentRequired(resource, accepts, error);
  return json(body, 402, { [PAYMENT_REQUIRED_HEADER]: encodeX402(body) });
}

export const paymentResponseHeader = (settle: SettleResponse) => ({ [PAYMENT_RESPONSE_HEADER]: encodeX402(settle) });

export type Gate =
  | { paid: false; response: Response }
  | { paid: true; payment: PaymentPayload; requirement: PaymentRequirements; payer?: string; settle(): Promise<{ ok: true; settle: SettleResponse; header: Record<string, string> } | { ok: false; response: Response }> };

/**
 * x402 gate in the standard order: verify the payment, let the caller do the work, then settle.
 * Work that fails is never charged; a payment that fails to settle gets no result.
 */
export async function x402(req: Request, resource: ResourceInfo, accepts: PaymentRequirements[], facilitator: Facilitator): Promise<Gate> {
  const payment = readPayment(req);
  if (payment === 'malformed') return { paid: false, response: paymentRequiredResponse(resource, accepts, `malformed ${PAYMENT_HEADER} header`) };
  const v = await verifyPayment(payment, accepts, facilitator);
  if (!v.ok) return { paid: false, response: paymentRequiredResponse(resource, accepts, payment ? v.error : undefined) };
  return {
    paid: true,
    payment: payment!,
    requirement: v.requirement,
    payer: v.payer,
    async settle() {
      const s = await settleVerified(payment!, v.requirement, facilitator);
      return s.ok ? { ok: true, settle: s.settle, header: paymentResponseHeader(s.settle) } : { ok: false, response: paymentRequiredResponse(resource, accepts, s.error) };
    },
  };
}
