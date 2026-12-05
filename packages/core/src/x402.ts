import {
  erc20Abi,
  getAddress,
  isHex,
  parseEventLogs,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem';

/**
 * x402: HTTP 402 Payment Required for machine payments.
 *
 * The server answers an unpaid request with 402 and a list of accepted payment requirements.
 * The client pays and retries with an `X-PAYMENT` header; the server verifies and returns the
 * resource with an `X-PAYMENT-RESPONSE` header. Payments here are USDC transfers on the market's
 * chain (Hedera EVM, or the local chain), verified directly from the transaction receipt, so no
 * facilitator is needed.
 */
export const X402_VERSION = 1;
export const PAYMENT_HEADER = 'X-PAYMENT';
export const PAYMENT_RESPONSE_HEADER = 'X-PAYMENT-RESPONSE';

export interface PaymentRequirements {
  scheme: 'exact';
  network: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: Address;
  maxTimeoutSeconds: number;
  asset: Address;
  extra?: Record<string, unknown>;
}

export interface PaymentRequired {
  x402Version: number;
  error?: string;
  accepts: PaymentRequirements[];
}

export interface PaymentPayload {
  x402Version: number;
  scheme: 'exact';
  network: string;
  payload: { txHash: Hex; from: Address };
}

export interface SettleResponse {
  success: boolean;
  transaction: Hex;
  network: string;
  payer: Address;
}

const enc = (o: unknown) => {
  const bytes = new TextEncoder().encode(JSON.stringify(o));
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const dec = <T>(s: string): T => {
  const bin = atob(s);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
};
export const encodeX402 = enc;
export const decodeX402 = dec;

export function requirements(o: {
  price: bigint;
  payTo: Address;
  asset: Address;
  network: string;
  resource: string;
  description: string;
  mimeType?: string;
  timeoutSec?: number;
}): PaymentRequirements {
  return {
    scheme: 'exact',
    network: o.network,
    maxAmountRequired: o.price.toString(),
    resource: o.resource,
    description: o.description,
    mimeType: o.mimeType ?? 'application/json',
    payTo: o.payTo,
    maxTimeoutSeconds: o.timeoutSec ?? 300,
    asset: o.asset,
    extra: { name: 'USD Coin', decimals: 6 },
  };
}

export const paymentRequired = (req: PaymentRequirements, error = 'X-PAYMENT header is required'): PaymentRequired => ({
  x402Version: X402_VERSION,
  error,
  accepts: [req],
});

export type VerifyResult = { ok: true; settle: SettleResponse } | { ok: false; error: string };

/** Verifies X-PAYMENT headers against on-chain USDC transfers. Each payment is accepted once. */
export class PaymentVerifier {
  private used = new Set<string>();
  constructor(private client: PublicClient) {}

  async verify(header: string | null | undefined, req: PaymentRequirements): Promise<VerifyResult> {
    if (!header) return { ok: false, error: 'X-PAYMENT header is required' };
    let p: PaymentPayload;
    try {
      p = dec<PaymentPayload>(header);
    } catch {
      return { ok: false, error: 'malformed X-PAYMENT header' };
    }
    if (p.x402Version !== X402_VERSION || p.scheme !== 'exact' || p.network !== req.network) {
      return { ok: false, error: 'unsupported payment scheme or network' };
    }
    const hash = p.payload?.txHash;
    if (!hash || !isHex(hash) || hash.length !== 66) return { ok: false, error: 'bad transaction hash' };
    const key = hash.toLowerCase();
    if (this.used.has(key)) return { ok: false, error: 'payment already used' };

    let receipt;
    try {
      receipt = await this.client.getTransactionReceipt({ hash });
    } catch {
      return { ok: false, error: 'payment transaction not found' };
    }
    if (receipt.status !== 'success') return { ok: false, error: 'payment transaction failed' };

    const from = getAddress(p.payload.from);
    const transfers = parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: receipt.logs });
    const paid = transfers.some(
      (l) =>
        getAddress(l.address) === getAddress(req.asset) &&
        getAddress(l.args.to) === getAddress(req.payTo) &&
        getAddress(l.args.from) === from &&
        l.args.value >= BigInt(req.maxAmountRequired),
    );
    if (!paid) return { ok: false, error: 'no matching USDC transfer in transaction' };

    const [block, latest] = await Promise.all([
      this.client.getBlock({ blockNumber: receipt.blockNumber }),
      this.client.getBlock(),
    ]);
    if (Number(latest.timestamp - block.timestamp) > req.maxTimeoutSeconds) {
      return { ok: false, error: 'payment expired' };
    }
    this.used.add(key);
    return { ok: true, settle: { success: true, transaction: hash, network: req.network, payer: from } };
  }
}

/** Something that can pay x402 requirements. */
export interface Payer {
  address: Address;
  pay(to: Address, asset: Address, amount: bigint): Promise<Hex>;
}

export function evmPayer(
  wallet: WalletClient<Transport, Chain, Account>,
  publicClient: PublicClient,
): Payer {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    address: wallet.account.address,
    // payments from one wallet go out one at a time so nonces never collide
    pay(to, asset, amount) {
      const run = async () => {
        const hash = await wallet.writeContract({ address: asset, abi: erc20Abi, functionName: 'transfer', args: [to, amount] });
        await publicClient.waitForTransactionReceipt({ hash });
        return hash;
      };
      const next = queue.then(run, run);
      queue = next.catch(() => undefined);
      return next;
    },
  };
}

export interface Paid {
  amount: bigint;
  txHash: Hex;
  payTo: Address;
}

/** fetch() that settles an x402 402 response and retries, up to `maxAmount`. */
export async function fetchWithPayment(
  url: string,
  init: RequestInit,
  payer: Payer,
  opts: { maxAmount: bigint },
): Promise<{ response: Response; paid?: Paid }> {
  const first = await fetch(url, init);
  if (first.status !== 402) return { response: first };
  const body = (await first.json()) as PaymentRequired;
  const req = body.accepts?.find((a) => a.scheme === 'exact');
  if (!req) throw new Error(`x402: no supported payment option at ${url}`);
  const amount = BigInt(req.maxAmountRequired);
  if (amount > opts.maxAmount) throw new Error(`x402: ${url} asks ${amount}, above limit ${opts.maxAmount}`);

  const txHash = await payer.pay(req.payTo, req.asset, amount);
  const header = enc({
    x402Version: X402_VERSION,
    scheme: 'exact',
    network: req.network,
    payload: { txHash, from: payer.address },
  } satisfies PaymentPayload);
  const headers = new Headers(init.headers);
  headers.set(PAYMENT_HEADER, header);
  const response = await fetch(url, { ...init, headers });
  return { response, paid: { amount, txHash, payTo: req.payTo } };
}
