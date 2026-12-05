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
 * resource with an `X-PAYMENT-RESPONSE` header. No facilitator: on Hedera a payment is a native HTS
 * token transfer, checked against the mirror node by its transaction id; on the local chain it is an
 * ERC-20 transfer, checked against its receipt.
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
  /** txHash for an EVM transfer, transactionId (e.g. 0.0.123@1700000000.000000001) for an HTS transfer */
  payload: { txHash?: Hex; transactionId?: string; from: Address };
}

export interface SettleResponse {
  success: boolean;
  transaction: string;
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
  tokenName?: string;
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
    extra: { name: o.tokenName ?? 'USD Coin', decimals: 6, ...(hederaTokenId(o.asset) && o.network.startsWith('hedera') ? { tokenId: hederaTokenId(o.asset) } : {}) },
  };
}

export const paymentRequired = (req: PaymentRequirements, error = 'X-PAYMENT header is required'): PaymentRequired => ({
  x402Version: X402_VERSION,
  error,
  accepts: [req],
});

export type VerifyResult = { ok: true; settle: SettleResponse } | { ok: false; error: string };

/** Checks an X-PAYMENT header against the payment requirements it answers. */
export interface Verifier {
  verify(header: string | null | undefined, req: PaymentRequirements): Promise<VerifyResult>;
}

/** Hedera token id (0.0.n) behind a long-zero EVM address, or null for an ordinary address. */
export function hederaTokenId(address: string): string | null {
  const a = address.toLowerCase();
  if (!/^0x0{24}[0-9a-f]{16}$/.test(a)) return null;
  return `0.0.${BigInt('0x' + a.slice(-16))}`;
}

/** 0.0.123@1700000000.000000001 → 0.0.123-1700000000-000000001, the mirror node's form. */
export const mirrorTxId = (id: string) => id.replace('@', '-').replace(/\.(\d+)$/, '-$1');

/** Verifies X-PAYMENT headers against ERC-20 transfers in EVM receipts. Each payment is accepted once. */
export class PaymentVerifier implements Verifier {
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


interface MirrorTransfer {
  account: string;
  amount: number;
  token_id?: string;
}

/**
 * Verifies HTS payments on Hedera through the public mirror node: the transaction must have
 * succeeded, moved at least the price in the requested token from the payer to payTo, and be
 * recent. Mirror nodes lag consensus by a few seconds, so lookups retry briefly.
 */
export class MirrorPaymentVerifier implements Verifier {
  private used = new Set<string>();
  private ids = new Map<string, string>();
  constructor(
    private mirror: string,
    private opts: { waitMs?: number } = {},
  ) {}

  private async accountId(address: string): Promise<string | null> {
    const key = address.toLowerCase();
    const hit = this.ids.get(key);
    if (hit) return hit;
    const r = await fetch(`${this.mirror}/api/v1/accounts/${key}`);
    if (!r.ok) return null;
    const id = ((await r.json()) as { account?: string }).account ?? null;
    if (id) this.ids.set(key, id);
    return id;
  }

  private async transaction(id: string) {
    const deadline = Date.now() + (this.opts.waitMs ?? 20_000);
    for (;;) {
      const r = await fetch(`${this.mirror}/api/v1/transactions/${mirrorTxId(id)}`);
      if (r.ok) {
        const list = ((await r.json()) as { transactions?: { result: string; consensus_timestamp: string; token_transfers?: MirrorTransfer[] }[] }).transactions ?? [];
        if (list.length) return list;
      }
      if (Date.now() > deadline) return null;
      await new Promise((res) => setTimeout(res, 1500));
    }
  }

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
    const id = p.payload?.transactionId;
    if (!id || !/^0\.0\.\d+@\d+\.\d+$/.test(id)) return { ok: false, error: 'transactionId required (0.0.n@seconds.nanos)' };
    if (this.used.has(id)) return { ok: false, error: 'payment already used' };
    const token = hederaTokenId(req.asset);
    if (!token) return { ok: false, error: 'asset is not an HTS token' };

    const [payTo, payer, txs] = await Promise.all([this.accountId(req.payTo), this.accountId(p.payload.from), this.transaction(id)]);
    if (!txs) return { ok: false, error: 'payment transaction not found on the mirror node' };
    if (!payTo || !payer) return { ok: false, error: 'unknown payer or payee account' };
    const tx = txs.find((t) => t.result === 'SUCCESS');
    if (!tx) return { ok: false, error: 'payment transaction failed' };
    const moves = (tx.token_transfers ?? []).filter((t) => t.token_id === token);
    const credited = moves.filter((t) => t.account === payTo && t.amount > 0).reduce((s, t) => s + BigInt(t.amount), 0n);
    const debited = moves.some((t) => t.account === payer && t.amount < 0);
    if (!debited || credited < BigInt(req.maxAmountRequired)) return { ok: false, error: 'no matching token transfer in transaction' };
    if (Date.now() / 1000 - Number(tx.consensus_timestamp) > req.maxTimeoutSeconds) return { ok: false, error: 'payment expired' };

    this.used.add(id);
    return { ok: true, settle: { success: true, transaction: id, network: req.network, payer: getAddress(p.payload.from) } };
  }
}

/** Something that can pay x402 requirements. */
export interface Payer {
  address: Address;
  /** returns an EVM transaction hash (0x…) or a Hedera transaction id (0.0.n@s.ns) */
  pay(to: Address, asset: Address, amount: bigint): Promise<string>;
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
  /** EVM transaction hash or Hedera transaction id */
  txHash: string;
  payTo: Address;
}

/** fetch() that settles an x402 402 response and retries, up to `maxAmount`. */
export async function fetchWithPayment(
  url: string,
  init: RequestInit,
  payer: Payer,
  opts: { maxAmount: bigint; asset?: Address },
): Promise<{ response: Response; paid?: Paid }> {
  const first = await fetch(url, init);
  if (first.status !== 402) return { response: first };
  const body = (await first.json()) as PaymentRequired;
  const req = body.accepts?.find((a) => a.scheme === 'exact' && (!opts.asset || getAddress(a.asset) === getAddress(opts.asset)));
  if (!req) throw new Error(`x402: no supported payment option at ${url}`);
  const amount = BigInt(req.maxAmountRequired);
  if (amount < 0n || amount > opts.maxAmount) throw new Error(`x402: ${url} asks ${amount}, above limit ${opts.maxAmount}`);

  const txHash = await payer.pay(req.payTo, req.asset, amount);
  const ref = txHash.startsWith('0x') ? { txHash: txHash as Hex } : { transactionId: txHash };
  const header = enc({
    x402Version: X402_VERSION,
    scheme: 'exact',
    network: req.network,
    payload: { ...ref, from: payer.address },
  } satisfies PaymentPayload);
  const headers = new Headers(init.headers);
  headers.set(PAYMENT_HEADER, header);
  const response = await fetch(url, { ...init, headers });
  return { response, paid: { amount, txHash, payTo: req.payTo } };
}
