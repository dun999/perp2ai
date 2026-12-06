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
 * x402 v2: HTTP 402 Payment Required for machine payments (https://x402.org).
 *
 * An unpaid request gets 402 with a base64 `PAYMENT-REQUIRED` header (and the same object as the
 * body) listing what the server accepts. The client signs a payment and retries with a
 * `PAYMENT-SIGNATURE` header; the server has a facilitator verify and settle it and answers with a
 * `PAYMENT-RESPONSE` header.
 *
 * On Hedera this is the standard `exact` scheme with the `cryptoTransfer` method: the client signs a
 * TransferTransaction whose fee payer (`transactionId.accountId`) is the facilitator's account named
 * in `extra.feePayer`, and the facilitator adds its signature and submits it. Payers need tokens, not
 * HBAR. Any x402 facilitator for `hedera:testnet` works, e.g. Blocky402.
 *
 * The local Anvil stack uses a development variant: the client sends the ERC-20 transfer itself and
 * the payload names the transaction hash.
 */
export const X402_VERSION = 2;
export const PAYMENT_REQUIRED_HEADER = 'PAYMENT-REQUIRED';
export const PAYMENT_HEADER = 'PAYMENT-SIGNATURE';
export const PAYMENT_RESPONSE_HEADER = 'PAYMENT-RESPONSE';
/** MCP transport keys (x402 transports-v2/mcp.md) */
export const MCP_PAYMENT_META = 'x402/payment';
export const MCP_PAYMENT_RESPONSE_META = 'x402/payment-response';

export interface ResourceInfo {
  url: string;
  description: string;
  mimeType: string;
  serviceName?: string;
}

export interface PaymentRequirements {
  scheme: 'exact';
  /** CAIP-2: hedera:testnet, hedera:mainnet, eip155:31337 */
  network: string;
  /** atomic units */
  amount: string;
  /** Hedera token id (0.0.n) or ERC-20 address */
  asset: string;
  /** Hedera account id (0.0.n) or EVM address */
  payTo: string;
  maxTimeoutSeconds: number;
  extra?: Record<string, unknown>;
}

export interface PaymentRequired {
  x402Version: number;
  error?: string;
  resource: ResourceInfo;
  accepts: PaymentRequirements[];
  extensions?: Record<string, unknown>;
}

export interface PaymentPayload {
  x402Version: number;
  resource?: ResourceInfo;
  accepted: PaymentRequirements;
  /** Hedera: { transaction: base64 partially signed TransferTransaction }; local: { transaction: 0x hash } */
  payload: { transaction: string; [k: string]: unknown };
  extensions?: Record<string, unknown>;
}

export interface VerifyResponse {
  isValid: boolean;
  invalidReason?: string;
  payer?: string;
}

export interface SettleResponse {
  success: boolean;
  errorReason?: string;
  /** Hedera transaction id (0.0.n@s.ns) or EVM transaction hash */
  transaction: string;
  network: string;
  payer?: string;
  amount?: string;
}

/** Verifies and settles payments: a remote x402 facilitator or one run in this process. */
export interface Facilitator {
  verify(payload: PaymentPayload, req: PaymentRequirements): Promise<VerifyResponse>;
  settle(payload: PaymentPayload, req: PaymentRequirements): Promise<SettleResponse>;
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

/** Hedera token id (0.0.n) behind a long-zero EVM address, or null for an ordinary address. */
export function hederaTokenId(address: string): string | null {
  const a = address.toLowerCase();
  if (!/^0x0{24}[0-9a-f]{16}$/.test(a)) return null;
  return `0.0.${BigInt('0x' + a.slice(-16))}`;
}

/** Long-zero EVM address of a Hedera entity id (0.0.n). */
export function hederaEvmAddress(id: string): Address {
  const n = BigInt(id.split('.')[2]);
  return getAddress(`0x${n.toString(16).padStart(40, '0')}`);
}

/** Circle's USDC on Hedera testnet, accepted next to the deployment's test token. */
export const CIRCLE_TESTNET_USDC = '0.0.429274';

/**
 * Dollar tokens besides the deployment's own that payments and revenue count, as Hedera ids, from the
 * comma-separated EXTRA_USDC_TOKEN_IDS setting; unset on Hedera testnet, Circle's USDC.
 */
export function extraUsdcTokenIds(chainId: number, configured: string | undefined): string[] {
  const raw = configured ?? (chainId === 296 ? CIRCLE_TESTNET_USDC : '');
  return raw.split(',').map((t) => t.trim()).filter((t) => /^0\.0\.\d+$/.test(t));
}

const sameAsset = (a: string, b: string) => a.toLowerCase() === b.toLowerCase() || hederaTokenId(a) === b || hederaTokenId(b) === a;

export function requirements(o: {
  price: bigint;
  payTo: string;
  asset: string;
  network: string;
  timeoutSec?: number;
  extra?: Record<string, unknown>;
}): PaymentRequirements {
  return {
    scheme: 'exact',
    network: o.network,
    amount: o.price.toString(),
    asset: o.asset,
    payTo: o.payTo,
    maxTimeoutSeconds: o.timeoutSec ?? 180,
    ...(o.extra ? { extra: o.extra } : {}),
  };
}

export const paymentRequired = (resource: ResourceInfo, accepts: PaymentRequirements[], error = `${PAYMENT_HEADER} header is required`): PaymentRequired => ({
  x402Version: X402_VERSION,
  error,
  resource,
  accepts,
});

/** The requirement a payload answers, matched on every field the client could have changed. */
export function matchRequirement(accepts: PaymentRequirements[], p: PaymentPayload): PaymentRequirements | undefined {
  const a = p.accepted;
  if (!a) return undefined;
  return accepts.find(
    (r) =>
      r.scheme === a.scheme &&
      r.network === a.network &&
      r.amount === a.amount &&
      sameAsset(r.asset, a.asset) &&
      r.payTo.toLowerCase() === String(a.payTo).toLowerCase() &&
      (r.extra?.feePayer ?? null) === (a.extra?.feePayer ?? null),
  );
}

/** A remote facilitator speaking the x402 HTTP API (POST /verify, POST /settle, GET /supported). */
export class HttpFacilitator implements Facilitator {
  constructor(
    public url: string,
    private timeoutMs = 60_000,
  ) {
    this.url = url.replace(/\/$/, '');
  }

  private async post<T>(path: string, paymentPayload: PaymentPayload, paymentRequirements: PaymentRequirements): Promise<T> {
    const r = await fetch(`${this.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ x402Version: X402_VERSION, paymentPayload, paymentRequirements }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await r.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`facilitator ${path} ${r.status}: ${text.slice(0, 160)}`);
    }
  }

  verify(p: PaymentPayload, r: PaymentRequirements) {
    return this.post<VerifyResponse>('/verify', p, r);
  }
  settle(p: PaymentPayload, r: PaymentRequirements) {
    return this.post<SettleResponse>('/settle', p, r);
  }

  /** The fee payer this facilitator signs as on `network`, from GET /supported. */
  async feePayer(network: string): Promise<string | null> {
    const r = await fetch(`${this.url}/supported`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return null;
    const body = (await r.json()) as { kinds?: { x402Version: number; scheme: string; network: string; extra?: { feePayer?: string } }[] };
    const kind = body.kinds?.find((k) => k.x402Version === X402_VERSION && k.scheme === 'exact' && k.network === network);
    return kind ? (kind.extra?.feePayer ?? '') : null;
  }
}

/** Sends each payment to the facilitator whose fee payer the requirement names. */
export class FacilitatorRouter implements Facilitator {
  constructor(private routes: { feePayer: string | null; facilitator: Facilitator }[]) {}
  private pick(r: PaymentRequirements) {
    const fp = (r.extra?.feePayer as string | undefined) ?? null;
    const hit = this.routes.find((x) => x.feePayer === fp) ?? (fp === null ? this.routes[0] : undefined);
    if (!hit) throw new Error(`no facilitator for fee payer ${fp}`);
    return hit.facilitator;
  }
  verify(p: PaymentPayload, r: PaymentRequirements) {
    return this.pick(r).verify(p, r);
  }
  settle(p: PaymentPayload, r: PaymentRequirements) {
    return this.pick(r).settle(p, r);
  }
}

/**
 * Local development facilitator: the payload names an ERC-20 transfer the client already sent, and
 * verification reads its receipt. Each transaction is accepted once.
 */
export class LocalEvmFacilitator implements Facilitator {
  private used = new Set<string>();
  constructor(private client: PublicClient) {}

  async verify(p: PaymentPayload, req: PaymentRequirements): Promise<VerifyResponse> {
    const hash = p.payload?.transaction as Hex;
    if (!hash || !isHex(hash) || hash.length !== 66) return { isValid: false, invalidReason: 'invalid_payload' };
    if (this.used.has(hash.toLowerCase())) return { isValid: false, invalidReason: 'payment_already_used' };
    let receipt;
    try {
      receipt = await this.client.getTransactionReceipt({ hash });
    } catch {
      return { isValid: false, invalidReason: 'transaction_not_found' };
    }
    if (receipt.status !== 'success') return { isValid: false, invalidReason: 'transaction_failed' };
    const transfers = parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: receipt.logs });
    const hit = transfers.find(
      (l) => getAddress(l.address) === getAddress(req.asset) && getAddress(l.args.to) === getAddress(req.payTo) && l.args.value === BigInt(req.amount),
    );
    if (!hit) return { isValid: false, invalidReason: 'invalid_exact_evm_payload_recipient_mismatch' };
    const [block, latest] = await Promise.all([this.client.getBlock({ blockNumber: receipt.blockNumber }), this.client.getBlock()]);
    if (Number(latest.timestamp - block.timestamp) > req.maxTimeoutSeconds) return { isValid: false, invalidReason: 'payment_expired' };
    return { isValid: true, payer: getAddress(hit.args.from) };
  }

  async settle(p: PaymentPayload, req: PaymentRequirements): Promise<SettleResponse> {
    const v = await this.verify(p, req);
    const hash = p.payload.transaction;
    if (!v.isValid) return { success: false, errorReason: v.invalidReason, transaction: '', network: req.network };
    this.used.add(hash.toLowerCase());
    return { success: true, transaction: hash, network: req.network, payer: v.payer, amount: req.amount };
  }
}

/** Something that can pay x402 requirements. */
export interface Payer {
  address: Address;
  /** CAIP-2 networks this payer can pay on */
  networks: string[];
  /** The scheme payload for `req`: a signed, unsent transfer on Hedera. */
  sign(req: PaymentRequirements): Promise<PaymentPayload['payload']>;
}

/** Local development payer: sends the ERC-20 transfer and names its hash. */
export function evmPayer(wallet: WalletClient<Transport, Chain, Account>, publicClient: PublicClient): Payer {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    address: wallet.account.address,
    networks: [`eip155:${wallet.chain.id}`],
    // payments from one wallet go out one at a time so nonces never collide
    sign(req) {
      const run = async () => {
        const hash = await wallet.writeContract({ address: getAddress(req.asset), abi: erc20Abi, functionName: 'transfer', args: [getAddress(req.payTo), BigInt(req.amount)] });
        await publicClient.waitForTransactionReceipt({ hash });
        return { transaction: hash, from: wallet.account.address };
      };
      const next = queue.then(run, run);
      queue = next.catch(() => undefined);
      return next;
    },
  };
}

export interface Paid {
  amount: bigint;
  asset: string;
  payTo: string;
  /** settled transaction (Hedera transaction id or EVM hash), from PAYMENT-RESPONSE */
  transaction?: string;
}

/** Reads the PaymentRequired a 402 response carries (header first, then the JSON body). */
export async function readPaymentRequired(r: Response): Promise<PaymentRequired | null> {
  const h = r.headers.get(PAYMENT_REQUIRED_HEADER);
  if (h) {
    try {
      return dec<PaymentRequired>(h);
    } catch {
      /* fall through to the body */
    }
  }
  try {
    const body = (await r.json()) as PaymentRequired;
    return body?.accepts ? body : null;
  } catch {
    return null;
  }
}

/** The first acceptable requirement: a network the payer can use, an allowed asset, within budget. */
export function chooseRequirement(accepts: PaymentRequirements[], payer: Payer, opts: { maxAmount: bigint; assets?: string[] }) {
  const usable = accepts.filter((a) => a.scheme === 'exact' && payer.networks.includes(a.network) && BigInt(a.amount) >= 0n && BigInt(a.amount) <= opts.maxAmount);
  if (!opts.assets?.length) return usable[0];
  for (const want of opts.assets) {
    const hit = usable.find((a) => sameAsset(a.asset, want));
    if (hit) return hit;
  }
  return undefined;
}

/** Builds the PAYMENT-SIGNATURE value answering `req`. */
export async function signPayment(payer: Payer, req: PaymentRequirements, resource?: ResourceInfo): Promise<PaymentPayload> {
  return { x402Version: X402_VERSION, ...(resource ? { resource } : {}), accepted: req, payload: await payer.sign(req) };
}

/** fetch() that answers an x402 402 response with a signed payment and retries, up to `maxAmount`. */
export async function fetchWithPayment(
  url: string,
  init: RequestInit,
  payer: Payer,
  opts: { maxAmount: bigint; assets?: string[] },
): Promise<{ response: Response; paid?: Paid }> {
  const first = await fetch(url, init);
  if (first.status !== 402) return { response: first };
  const required = await readPaymentRequired(first);
  if (!required) throw new Error(`x402: ${url} answered 402 without payment requirements`);
  const req = chooseRequirement(required.accepts ?? [], payer, opts);
  if (!req) {
    const asks = (required.accepts ?? []).map((a) => `${a.amount} of ${a.asset} on ${a.network}`).join(', ');
    throw new Error(`x402: no payment option at ${url} within ${opts.maxAmount} (asks ${asks || 'nothing'})`);
  }
  const payment = await signPayment(payer, req, required.resource);
  const headers = new Headers(init.headers);
  headers.set(PAYMENT_HEADER, enc(payment));
  const response = await fetch(url, { ...init, headers });
  const settled = response.headers.get(PAYMENT_RESPONSE_HEADER);
  let transaction: string | undefined;
  if (settled) {
    try {
      transaction = dec<SettleResponse>(settled).transaction;
    } catch {
      /* ignore a malformed receipt */
    }
  }
  return { response, paid: response.ok || transaction ? { amount: BigInt(req.amount), asset: req.asset, payTo: req.payTo, transaction } : undefined };
}
