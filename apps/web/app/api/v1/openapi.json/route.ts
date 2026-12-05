import { json, preflight } from '@/lib/api';
import { openapi } from '@/lib/openapi';

export const dynamic = 'force-static';
export const OPTIONS = preflight;

export function GET() {
  return json(openapi);
}
