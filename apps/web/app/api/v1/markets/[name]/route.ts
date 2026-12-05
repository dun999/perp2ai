import { ApiError, handle, nameParam, preflight } from '@/lib/api';
import { getDetail } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => {
    const name = nameParam((await params).name);
    const detail = await getDetail(name);
    if (!detail) throw new ApiError(404, `no market for ${name}`);
    return detail;
  });
}
