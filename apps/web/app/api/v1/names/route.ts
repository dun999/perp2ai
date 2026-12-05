import { ApiError, handle, preflight, rateLimit } from '@/lib/api';
import { listAgents, relayRegistration } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** Same list as /api/v1/agents. */
export async function GET() {
  return handle(() => listAgents());
}

/**
 * Body {label, owner, addr, texts, deadline, signature}: a registration the owner signed. The server's
 * relayer submits it and pays the gas; the name belongs to the signer.
 */
export async function POST(req: Request) {
  return handle(async () => {
    rateLimit(req, 'names', 5, 600);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') throw new ApiError(400, 'JSON body required');
    return relayRegistration(body);
  });
}
