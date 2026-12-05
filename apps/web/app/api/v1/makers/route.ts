import { handle, preflight } from '@/lib/api';
import { makers } from '@/lib/agents';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

/** Market makers from the contract's registry, with their ENS quote endpoints and verification. */
export async function GET() {
  return handle(() => makers());
}
