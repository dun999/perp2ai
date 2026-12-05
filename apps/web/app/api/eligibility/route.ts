import { ApiError, handle, nameParam } from '@/lib/api';
import { eligibility } from '@/lib/agents';
import { deployment, names, pub } from '@/lib/server';
import { RECORDS, nodeOf, perpMarketAbi } from '@perp2ai/core';

export const dynamic = 'force-dynamic';

/** What it takes to list a name: an address record, a fresh index, enough history and payers. */
export async function GET(req: Request) {
  return handle(async () => {
    const name = nameParam(new URL(req.url).searchParams.get('name') ?? '');
    const d = deployment();
    const ns = names();
    if (!d || !ns) throw new ApiError(503, 'no chain connected');
    const [addr, owner, service, market, e] = await Promise.all([
      ns.addr(name).catch(() => null),
      ns.owner(name).catch(() => null),
      ns.text(name, RECORDS.service).catch(() => null),
      pub().readContract({ address: d.perp, abi: perpMarketAbi, functionName: 'getMarket', args: [nodeOf(name)] }),
      eligibility(name),
    ]);
    return { name, id: nodeOf(name), addr, owner, service, listed: market.listed, sponsored: market.sponsored, ...e };
  });
}
