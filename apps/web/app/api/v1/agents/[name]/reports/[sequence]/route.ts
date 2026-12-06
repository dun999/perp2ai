import { handle, nameParam, preflight } from '@/lib/api';
import { publishedReport } from '@/lib/identity';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;
export async function GET(_req: Request, { params }: { params: Promise<{ name: string; sequence: string }> }) {
  return handle(async () => {
    const p = await params;
    return publishedReport(nameParam(p.name), p.sequence);
  });
}
