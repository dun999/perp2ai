import { getAddress, verifyTypedData, type Address, type Hex, type PublicClient } from 'viem';
import { perpMarketAbi } from './abis';
import { perpDomain, quoteTypes, quoteFromJson, type Quote, type QuoteResponse } from './eip712';
import { nodeOf, type NameService } from './names';
import { RECORDS } from './records';
import { fetchWithPayment, type Payer } from './x402';

export interface MakerInfo {
  address: Address;
  name: string;
  endpoint: string | null;
  /** the name's ENS address record matches the maker's signing address */
  verified: boolean;
}

/** Finds market makers through the contract's maker registry and their ENS records. */
export async function discoverMakers(pub: PublicClient, perp: Address, names: NameService): Promise<MakerInfo[]> {
  const [addrs, ensNames] = await pub.readContract({ address: perp, abi: perpMarketAbi, functionName: 'makers' });
  return Promise.all(
    addrs.map(async (address, i) => {
      const name = ensNames[i];
      const [endpoint, addr] = await Promise.all([names.text(name, RECORDS.quote).catch(() => null), names.addr(name).catch(() => null)]);
      return { address: getAddress(address), name, endpoint, verified: !!addr && getAddress(addr) === getAddress(address) };
    }),
  );
}

export interface BoughtQuote {
  maker: MakerInfo;
  quote: Quote;
  signature: Hex;
  fee: bigint;
  /** EVM transaction hash or Hedera transaction id of the quote fee */
  feeTx?: string;
}

export interface QuoteFailure {
  maker: MakerInfo;
  error: string;
}

/** Requests a firm quote from every verified maker over x402, paying each maker's quote fee. */
export async function buyQuotes(o: {
  makers: MakerInfo[];
  market: string;
  size: bigint;
  taker: Address;
  payer: Payer;
  maxFee: bigint;
  /** dollar tokens to pay quote fees with, in order of preference (EVM address or Hedera id) */
  assets?: string[];
  domain?: ReturnType<typeof perpDomain>;
}): Promise<{ quotes: BoughtQuote[]; failures: QuoteFailure[] }> {
  const quotes: BoughtQuote[] = [];
  const failures: QuoteFailure[] = [];
  for (const maker of o.makers) {
    if (!maker.verified || !maker.endpoint) {
      failures.push({ maker, error: maker.endpoint ? 'ENS address does not match maker' : 'no quote endpoint in ENS' });
      continue;
    }
    try {
      const url = `${maker.endpoint}?market=${encodeURIComponent(o.market)}&size=${o.size}&taker=${o.taker}`;
      const { response, paid } = await fetchWithPayment(url, { method: 'GET' }, o.payer, { maxAmount: o.maxFee, assets: o.assets });
      if (!response.ok) {
        failures.push({ maker, error: `${response.status} ${(await response.text()).slice(0, 120)}` });
        continue;
      }
      const body = (await response.json()) as QuoteResponse;
      const quote = quoteFromJson(body.quote);
      if (quote.market.toLowerCase() !== nodeOf(o.market) || getAddress(quote.maker) !== maker.address || getAddress(quote.taker) !== getAddress(o.taker) || quote.size !== o.size) {
        failures.push({ maker, error: 'quote does not match request' });
        continue;
      }
      if (o.domain && !await verifyTypedData({ address: maker.address, domain: o.domain, types: quoteTypes, primaryType: 'Quote', message: quote, signature: body.signature })) {
        failures.push({ maker, error: 'invalid quote signature' });
        continue;
      }
      quotes.push({ maker, quote, signature: body.signature, fee: paid?.amount ?? 0n, feeTx: paid?.transaction });
    } catch (e) {
      failures.push({ maker, error: (e as Error).message.slice(0, 160) });
    }
  }
  return { quotes, failures };
}

/** Lowest price to buy, highest to sell. */
export function bestQuote<T extends { quote: Quote }>(quotes: T[]): T | undefined {
  return [...quotes].sort((a, b) => {
    const buy = a.quote.size > 0n;
    if (a.quote.price === b.quote.price) return 0;
    return buy ? (a.quote.price < b.quote.price ? -1 : 1) : a.quote.price > b.quote.price ? -1 : 1;
  })[0];
}
