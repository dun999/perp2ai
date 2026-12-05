export { deploymentsDir, loadDeployment, loadEnsDeployment } from './deploy';
import { AccountId, Client, Hbar, PrivateKey, TokenId, TopicMessageSubmitTransaction, TransactionId, TransactionRecordQuery, TransferTransaction } from '@hashgraph/sdk';
import { getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Address, Hex } from 'viem';
import type { Publisher } from './consensus';
import { MirrorPaymentVerifier, X402_VERSION, decodeX402, hederaTokenId, type Payer, type PaymentPayload, type PaymentRequirements, type Verifier, type VerifyResult } from './x402';

export type HederaNetwork = 'testnet' | 'mainnet';

/** An ECDSA key as 0x-prefixed 32-byte hex, from raw hex or DER (what the Hedera portal shows). */
export function normaliseEcdsaKey(key: string): Hex {
  const k = key.trim().replace(/^0x/, '');
  const pk = /^30[0-9a-f]+$/i.test(k) && k.length > 64 ? PrivateKey.fromStringDer(k) : PrivateKey.fromStringECDSA(k);
  return `0x${pk.toStringRaw()}`;
}

/** Hedera account id (0.0.n) for an EVM address, from the mirror node. */
export async function accountIdOf(mirror: string, address: string): Promise<string | null> {
  const r = await fetch(`${mirror}/api/v1/accounts/${address.toLowerCase()}`);
  if (!r.ok) return null;
  return ((await r.json()) as { account?: string }).account ?? null;
}

function clientFor(network: HederaNetwork) {
  return network === 'mainnet' ? Client.forMainnet() : Client.forTestnet();
}

/** Publishes to a real Hedera Consensus Service topic. */
export class HederaHcsPublisher implements Publisher {
  private client: Client;
  constructor(opts: { network: HederaNetwork; operatorId: string; operatorKey: string }) {
    this.client = clientFor(opts.network);
    this.client.setOperator(AccountId.fromString(opts.operatorId), PrivateKey.fromStringECDSA(opts.operatorKey.replace(/^0x/, '')));
  }
  async publish(topicId: string, message: string) {
    const tx = await new TopicMessageSubmitTransaction({ topicId, message }).execute(this.client);
    const receipt = await tx.getReceipt(this.client);
    return receipt.topicSequenceNumber ? Number(receipt.topicSequenceNumber.toString()) : undefined;
  }
}

/**
 * Pays x402 requirements on Hedera with a native HTS transfer, signed and paid for by the payer's
 * own account (an ECDSA account whose EVM address is `address`). Returns the transaction id, which
 * the payee checks on the mirror node.
 */
export function hederaPayer(opts: { network: HederaNetwork; key: string; mirror: string }): Payer & { hbar(to: Address, hbar: number): Promise<string> } {
  const key = normaliseEcdsaKey(opts.key);
  const address = privateKeyToAccount(key).address;
  let client: Client | null = null;
  const ready = async () => {
    if (client) return client;
    const id = await accountIdOf(opts.mirror, address);
    if (!id) throw new Error(`${address} has no Hedera account yet`);
    client = clientFor(opts.network).setOperator(AccountId.fromString(id), PrivateKey.fromStringECDSA(key.slice(2)));
    return client;
  };
  const submit = async (tx: TransferTransaction) => {
    const c = await ready();
    const resp = await tx.execute(c);
    await resp.getReceipt(c);
    return resp.transactionId.toString();
  };
  return {
    address,
    async pay(to, asset, amount) {
      const c = await ready();
      const token = hederaTokenId(asset);
      if (!token) throw new Error(`${asset} is not an HTS token`);
      const t = TokenId.fromString(token);
      const from = c.operatorAccountId!;
      return submit(new TransferTransaction().addTokenTransfer(t, from, -Number(amount)).addTokenTransfer(t, AccountId.fromEvmAddress(0, 0, to), Number(amount)));
    },
    async hbar(to, hbar) {
      const c = await ready();
      return submit(new TransferTransaction().addHbarTransfer(c.operatorAccountId!, new Hbar(-hbar)).addHbarTransfer(AccountId.fromEvmAddress(0, 0, to), new Hbar(hbar)));
    },
  };
}

/**
 * Verifies HTS payments by asking Hedera's consensus nodes for the transaction record, which is
 * there within seconds of consensus, so verification does not wait on mirror-node lag. Record
 * queries cost a small fee, paid by the verifier's own account (`key`). Records stay on the nodes
 * for about three minutes; older payments fall back to the mirror node.
 */
export class HederaPaymentVerifier implements Verifier {
  private used = new Set<string>();
  private ids = new Map<string, string>();
  private client: Client | null = null;
  private mirrorVerifier: MirrorPaymentVerifier;
  constructor(private opts: { network: HederaNetwork; key: string; mirror: string }) {
    this.mirrorVerifier = new MirrorPaymentVerifier(opts.mirror, { waitMs: 90_000 });
  }

  private async ready() {
    if (this.client) return this.client;
    const key = normaliseEcdsaKey(this.opts.key);
    const id = await accountIdOf(this.opts.mirror, privateKeyToAccount(key).address);
    if (!id) throw new Error('the verifier has no Hedera account to pay for record queries');
    this.client = clientFor(this.opts.network).setOperator(AccountId.fromString(id), PrivateKey.fromStringECDSA(key.slice(2)));
    return this.client;
  }

  private async accountId(address: string) {
    const k = address.toLowerCase();
    let id = this.ids.get(k);
    if (!id) {
      id = (await accountIdOf(this.opts.mirror, k)) ?? undefined;
      if (id) this.ids.set(k, id);
    }
    return id ?? null;
  }

  async verify(header: string | null | undefined, req: PaymentRequirements): Promise<VerifyResult> {
    if (!header) return { ok: false, error: 'X-PAYMENT header is required' };
    let p: PaymentPayload;
    try {
      p = decodeX402<PaymentPayload>(header);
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

    let record;
    try {
      record = await new TransactionRecordQuery().setTransactionId(TransactionId.fromString(id)).setValidateReceiptStatus(false).execute(await this.ready());
    } catch {
      // gone from the nodes (or they are unreachable): the mirror node has the same record
      const v = await this.mirrorVerifier.verify(header, req);
      if (v.ok) this.used.add(id);
      return v;
    }
    if (record.receipt.status.toString() !== 'SUCCESS') return { ok: false, error: `payment transaction ${record.receipt.status.toString()}` };
    const [payTo, payer] = await Promise.all([this.accountId(req.payTo), this.accountId(p.payload.from)]);
    if (!payTo || !payer) return { ok: false, error: 'unknown payer or payee account' };
    const moves = record.tokenTransfers.get(token);
    let credited = 0n;
    let debited = false;
    for (const [account, amount] of moves ?? []) {
      const a = BigInt(amount.toString());
      if (account.toString() === payTo && a > 0n) credited += a;
      if (account.toString() === payer && a < 0n) debited = true;
    }
    if (!debited || credited < BigInt(req.maxAmountRequired)) return { ok: false, error: 'no matching token transfer in transaction' };
    if (Date.now() / 1000 - record.consensusTimestamp.seconds.toNumber() > req.maxTimeoutSeconds) return { ok: false, error: 'payment expired' };

    this.used.add(id);
    return { ok: true, settle: { success: true, transaction: id, network: req.network, payer: getAddress(p.payload.from) } };
  }
}
