import { getDetail } from '@/lib/server';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  let detail;
  try {
    detail = await getDetail(decodeURIComponent(name));
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : 'chain read failed' }, { status: 502 });
  }
  if (!detail) return Response.json({ error: 'unknown market' }, { status: 404 });
  return Response.json(detail);
}
