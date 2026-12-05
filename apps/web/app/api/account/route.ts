import { isAddress, isHex } from 'viem';
import { getAccount } from '@/lib/server';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const market = url.searchParams.get('market') ?? '';
  const address = url.searchParams.get('address') ?? '';
  if (!isHex(market) || market.length !== 66 || !isAddress(address)) {
    return Response.json({ error: 'market (bytes32) and address required' }, { status: 400 });
  }
  try {
    const account = await getAccount(market, address);
    return account ? Response.json(account) : Response.json({ error: 'no deployment' }, { status: 503 });
  } catch (e) {
    return Response.json({ error: (e as Error).message.split('\n')[0] }, { status: 502 });
  }
}
