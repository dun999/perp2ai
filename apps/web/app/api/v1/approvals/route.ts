import { handle, jsonObject, preflight, rateLimit } from '@/lib/api';
import { listApprovals, postApproval } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** Signed approvals waiting for a trader (?trader=0x…); the trader checks each signature itself. */
export async function GET(req: Request) {
  return handle(async () => listApprovals(new URL(req.url).searchParams.get('trader')));
}

/**
 * Body {trader, id, signature}: the approver's EIP-712 ApproveTrade signature for a trade the AI trader
 * is holding (see /api/v1/markets/{name}/decisions for the typed data to sign).
 */
export async function POST(req: Request) {
  return handle(async () => {
    rateLimit(req, 'approvals', 10, 600);
    return postApproval(await jsonObject(req));
  });
}
