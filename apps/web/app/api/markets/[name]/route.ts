import { getDetail } from '@/lib/server';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const detail = await getDetail(decodeURIComponent(name));
  if (!detail) return Response.json({ error: 'unknown market' }, { status: 404 });
  return Response.json(detail);
}
