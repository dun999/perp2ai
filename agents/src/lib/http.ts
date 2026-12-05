import { createServer } from 'node:http';
import {
  PAYMENT_HEADER,
  PAYMENT_RESPONSE_HEADER,
  encodeX402,
  paymentRequired,
  type PaymentRequirements,
  type PaymentVerifier,
  type SettleResponse,
} from '@perp2ai/core';

export type Handler = (req: Request) => Promise<Response>;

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
      const r = await handler(request);
      res.writeHead(r.status, Object.fromEntries(r.headers));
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

/**
 * x402 gate: returns a 402 Response when unpaid, or the settlement when the X-PAYMENT header
 * carries a valid payment.
 */
export async function x402(
  req: Request,
  requirements: PaymentRequirements,
  verifier: PaymentVerifier,
): Promise<{ paid: false; response: Response } | { paid: true; settle: SettleResponse; header: Record<string, string> }> {
  const header = req.headers.get(PAYMENT_HEADER);
  if (!header) return { paid: false, response: json(paymentRequired(requirements), 402) };
  const v = await verifier.verify(header, requirements);
  if (!v.ok) return { paid: false, response: json(paymentRequired(requirements, v.error), 402) };
  return { paid: true, settle: v.settle, header: { [PAYMENT_RESPONSE_HEADER]: encodeX402(v.settle) } };
}
