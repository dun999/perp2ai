import { handle, nameParam, preflight, jsonObject } from '@/lib/api';
import { registerIdentity } from '@/lib/identity';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;
export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => {
    const p = await params;
    return registerIdentity(nameParam(p.name), (await jsonObject(req)).from);
  });
}
