import { isAddress } from 'viem';
import { quoteToJson } from '@perp2ai/core';
import { requestQuotes } from '@/lib/quote-buyer';
import { ApiError } from '@/lib/api';
import type { QuoteDTO } from '@/lib/types';

export const dynamic = 'force-dynamic';

/**
 * The web app's quote agent: finds market makers through ENS and buys a firm quote from each over
 * x402, paying their quote fees, then hands the signed quotes to the trader's wallet to settle.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { market?: string; size?: string; taker?: string };
  if (!body.market || !body.size || !/^-?\d+$/.test(body.size) || !body.taker || !isAddress(body.taker)) {
    return Response.json({ error: 'market, size (wad) and taker required' }, { status: 400 });
  }
  try {
    const { quotes, failures } = await requestQuotes(body.market, BigInt(body.size), body.taker);
    const out: QuoteDTO[] = quotes.map((q) => ({ maker: q.maker, quote: quoteToJson(q.quote), signature: q.signature, fee: q.fee.toString(), feeTx: q.feeTx }));
    return Response.json({ quotes: out, failures: failures.map((f) => ({ maker: f.maker.name, error: f.error })) });
  } catch (e) {
    return Response.json({ error: (e as Error).message.split('\n')[0] }, { status: e instanceof ApiError ? e.status : 502 });
  }
}
