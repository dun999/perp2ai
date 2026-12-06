import { handle, preflight } from '@/lib/api';
import { marketPositions } from '@/lib/positions';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => marketPositions((await params).name));
}
