import { handle, preflight } from '@/lib/api';
import { marketFunding } from '@/lib/funding';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => marketFunding((await params).name));
}
