import { ApiError, handle, preflight } from '@/lib/api';
import { prepareRegistration } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** Body {label, owner, addr?, texts?}. Returns the EIP-712 request the owner signs. */
export async function POST(req: Request) {
  return handle(async () => {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') throw new ApiError(400, 'JSON body required');
    return prepareRegistration(body);
  });
}
