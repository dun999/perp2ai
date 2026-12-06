import { handle, nameParam, preflight } from '@/lib/api';
import { registrationFile } from '@/lib/identity';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => {
    const p = await params;
    return registrationFile(nameParam(p.name));
  });
}
