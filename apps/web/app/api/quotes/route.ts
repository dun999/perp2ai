import { createWalletClient, http, isAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ROLES, buyQuotes, chainFor, discoverMakers, evmPayer, localKey, quoteToJson, usdc } from '@perp2ai/core';
import { hederaPayer } from '@perp2ai/core/node';
import { CHAIN_ID, IS_LOCAL, RPC_URL, deployment, names, pub } from '@/lib/server';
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
  const d = deployment();
  const ns = names();
  const key = (process.env.QUOTE_BUYER_KEY as Hex | undefined) ?? (IS_LOCAL ? localKey(ROLES.webQuoter) : undefined);
  if (!d || !ns || !key) return Response.json({ error: 'quote agent not configured' }, { status: 503 });

  // fees go out as ERC-20 transfers on the local chain and as native HTS transfers on Hedera
  const payer = IS_LOCAL
    ? evmPayer(createWalletClient({ account: privateKeyToAccount(key), chain: chainFor(CHAIN_ID, RPC_URL), transport: http(RPC_URL) }), pub())
    : hederaPayer({ network: CHAIN_ID === 295 ? 'mainnet' : 'testnet', key, mirror: process.env.HEDERA_MIRROR_URL ?? 'https://testnet.mirrornode.hedera.com' });
  try {
    const makers = await discoverMakers(pub(), d.perp, ns);
    const { quotes, failures } = await buyQuotes({
      makers,
      market: body.market,
      size: BigInt(body.size),
      taker: body.taker,
      payer,
      maxFee: usdc(0.1),
    });
    const out: QuoteDTO[] = quotes.map((q) => ({ maker: q.maker, quote: quoteToJson(q.quote), signature: q.signature, fee: q.fee.toString(), feeTx: q.feeTx }));
    return Response.json({ quotes: out, failures: failures.map((f) => ({ maker: f.maker.name, error: f.error })) });
  } catch (e) {
    return Response.json({ error: (e as Error).message.split('\n')[0] }, { status: 502 });
  }
}
