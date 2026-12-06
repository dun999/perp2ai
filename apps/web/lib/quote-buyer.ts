import { createWalletClient, http, nonceManager, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ROLES, buyQuotes, chainFor, discoverMakers, evmPayer, localKey, perpDomain, usdc } from '@perp2ai/core';
import { hederaPayer } from '@perp2ai/core/node';
import { ApiError } from './api';
import { CHAIN_ID, IS_LOCAL, RPC_URL, deployment, names, pub } from './server';

/**
 * On the server that also runs the makers, reach them over the internal network instead of the public
 * address in their ENS record: MAKER_ROUTES="<public prefix>=<internal base>,...".
 */
function route(endpoint: string | null) {
  if (!endpoint) return endpoint;
  for (const r of (process.env.MAKER_ROUTES ?? '').split(',')) {
    const i = r.indexOf('=');
    const from = r.slice(0, i).trim();
    const to = r.slice(i + 1).trim();
    if (i > 0 && from && to && endpoint.startsWith(from)) return to + endpoint.slice(from.length);
  }
  return endpoint;
}

/** The service pays the x402 fee. Every maker signs for the supplied taker. */
export async function requestQuotes(market: string, size: bigint, taker: Address) {
  const d = deployment();
  const ns = names();
  const key = IS_LOCAL ? localKey(ROLES.webQuoter) : process.env.QUOTE_BUYER_KEY as Hex | undefined;
  if (!d || !ns || !key) throw new ApiError(503, 'quote agent not configured');
  const payer = IS_LOCAL
    ? evmPayer(createWalletClient({ account: privateKeyToAccount(key, { nonceManager }), chain: chainFor(CHAIN_ID, RPC_URL), transport: http(RPC_URL) }), pub())
    : hederaPayer({ network: CHAIN_ID === 295 ? 'mainnet' : 'testnet', key, mirror: process.env.HEDERA_MIRROR_URL ?? 'https://testnet.mirrornode.hedera.com' });
  const makers = (await discoverMakers(pub(), d.perp, ns))
    .filter(m => m.address.toLowerCase() !== taker.toLowerCase())
    .map(m => ({ ...m, endpoint: route(m.endpoint) }));
  const { quotes, failures } = await buyQuotes({ makers, market, size, taker, payer, maxFee: usdc(0.1), assets: [d.usdc], domain: perpDomain(CHAIN_ID, d.perp) });
  const { timestamp } = await pub().getBlock();
  const current = quotes.filter(q => q.quote.expiry >= timestamp);
  return { quotes: current, failures, expired: quotes.length - current.length };
}
