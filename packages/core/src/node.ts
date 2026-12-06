export { deploymentsDir, loadDeployment, loadEnsDeployment } from './deploy';
import { AccountId, Client, Hbar, PrivateKey, PublicKey, TokenId, TopicMessageSubmitTransaction, Transaction, TransactionId, TransferTransaction } from '@hashgraph/sdk';
import { privateKeyToAccount } from 'viem/accounts';
import type { Address, Hex } from 'viem';
import type { Publisher } from './consensus';
import { hederaTokenId, type Facilitator, type Payer, type PaymentPayload, type PaymentRequirements, type SettleResponse, type VerifyResponse } from './x402';

export type HederaNetwork = 'testnet' | 'mainnet';

/** Hedera network of an EVM chain id: 295 is mainnet, anything else (296) testnet. */
export const hederaNetworkOf = (chainId: number): HederaNetwork => (chainId === 295 ? 'mainnet' : 'testnet');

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

/** CAIP-2 id of a Hedera network. */
export const hederaCaip = (network: HederaNetwork) => `hedera:${network}`;

const entityId = (s: string) => /^0\.0\.\d+$/.test(s);

/**
 * An x402 payer on Hedera (standard `exact` scheme, `cryptoTransfer`): it signs a token transfer to
 * the payee whose fee payer is the facilitator named in the requirement, and never submits it, so it
 * needs tokens but no HBAR. `pay` and `hbar` are plain transfers for top-ups and faucets, paid by the
 * account itself.
 */
export function hederaPayer(opts: { network: HederaNetwork; key: string; mirror: string }): Payer & {
  accountId(): Promise<string>;
  pay(to: Address, asset: Address, amount: bigint): Promise<string>;
  hbar(to: Address, hbar: number): Promise<string>;
} {
  const key = normaliseEcdsaKey(opts.key);
  const pk = PrivateKey.fromStringECDSA(key.slice(2));
  const address = privateKeyToAccount(key).address;
  let id: AccountId | null = null;
  let client: Client | null = null;
  const accountId = async () => {
    if (id) return id;
    const found = await accountIdOf(opts.mirror, address);
    if (!found) throw new Error(`${address} has no Hedera account yet`);
    id = AccountId.fromString(found);
    return id;
  };
  const ready = async () => {
    if (client) return client;
    client = clientFor(opts.network).setOperator(await accountId(), pk);
    return client;
  };
  const submit = async (tx: TransferTransaction) => {
    const c = await ready();
    const resp = await tx.execute(c);
    await resp.getReceipt(c);
    return resp.transactionId.toString();
  };
  // an unsigned client only supplies the node list a transaction is frozen for
  const nodes = clientFor(opts.network);
  return {
    address,
    networks: [hederaCaip(opts.network)],
    accountId: async () => (await accountId()).toString(),
    async sign(req: PaymentRequirements) {
      if (req.network !== hederaCaip(opts.network)) throw new Error(`cannot pay on ${req.network}`);
      const feePayer = req.extra?.feePayer;
      if (typeof feePayer !== 'string' || !entityId(feePayer)) throw new Error('requirement has no Hedera fee payer');
      const from = await accountId();
      const to = entityId(req.payTo) ? AccountId.fromString(req.payTo) : AccountId.fromEvmAddress(0, 0, req.payTo);
      const amount = BigInt(req.amount);
      const tx = new TransferTransaction();
      if (req.asset === '0.0.0') {
        tx.addHbarTransfer(from, Hbar.fromTinybars(-Number(amount))).addHbarTransfer(to, Hbar.fromTinybars(Number(amount)));
      } else {
        const token = TokenId.fromString(entityId(req.asset) ? req.asset : (hederaTokenId(req.asset) ?? req.asset));
        tx.addTokenTransfer(token, from, -Number(amount)).addTokenTransfer(token, to, Number(amount));
      }
      tx.setTransactionId(TransactionId.generate(AccountId.fromString(feePayer))).freezeWith(nodes);
      await tx.sign(pk);
      return { transaction: Buffer.from(tx.toBytes()).toString('base64') };
    },
    async pay(to, asset, amount) {
      const c = await ready();
      const token = hederaTokenId(asset);
      if (!token) throw new Error(`${asset} is not an HTS token`);
      const t = TokenId.fromString(token);
      return submit(new TransferTransaction().addTokenTransfer(t, c.operatorAccountId!, -Number(amount)).addTokenTransfer(t, AccountId.fromEvmAddress(0, 0, to), Number(amount)));
    },
    async hbar(to, hbar) {
      const c = await ready();
      return submit(new TransferTransaction().addHbarTransfer(c.operatorAccountId!, new Hbar(-hbar)).addHbarTransfer(AccountId.fromEvmAddress(0, 0, to), new Hbar(hbar)));
    },
  };
}

interface MirrorKey {
  _type?: string;
  key?: string;
}

/**
 * An x402 facilitator for Hedera run in-process: it checks a client-signed TransferTransaction
 * against the requirement (the facilitator verification rules of the `exact` scheme), then signs as
 * fee payer and submits it. Used when a remote facilitator does not take an asset, and by servers
 * that pay their own customers' fees.
 */
export class HederaFacilitator implements Facilitator {
  private client: Client;
  private seen = new Set<string>();
  readonly network: string;
  constructor(
    private opts: { network: HederaNetwork; feePayerId: string; feePayerKey: string; mirror: string },
  ) {
    this.network = hederaCaip(opts.network);
    this.client = clientFor(opts.network).setOperator(AccountId.fromString(opts.feePayerId), PrivateKey.fromStringECDSA(normaliseEcdsaKey(opts.feePayerKey).slice(2)));
  }

  get feePayer() {
    return this.opts.feePayerId;
  }

  private async publicKey(account: string): Promise<PublicKey | null> {
    const r = await fetch(`${this.opts.mirror}/api/v1/accounts/${account}`);
    if (!r.ok) return null;
    const k = ((await r.json()) as { key?: MirrorKey }).key;
    if (!k?.key) return null;
    if (k._type === 'ECDSA_SECP256K1') return PublicKey.fromStringECDSA(k.key);
    if (k._type === 'ED25519') return PublicKey.fromStringED25519(k.key);
    return null; // key lists and thresholds are not supported here
  }

  /** Decodes and checks the payment; returns the transaction and the paying account. */
  private async check(p: PaymentPayload, req: PaymentRequirements): Promise<{ ok: true; tx: TransferTransaction; payer: string } | { ok: false; reason: string }> {
    if (p.x402Version !== 2 || req.scheme !== 'exact' || req.network !== this.network || p.accepted?.network !== req.network) return { ok: false, reason: 'unsupported_scheme' };
    if (req.extra?.feePayer !== this.opts.feePayerId) return { ok: false, reason: 'invalid_exact_hedera_fee_payer_mismatch' };
    const method = req.extra?.assetTransferMethod;
    if (method !== undefined && method !== 'cryptoTransfer') return { ok: false, reason: 'invalid_exact_hedera_unsupported_asset_transfer_method' };
    let tx: Transaction;
    try {
      tx = Transaction.fromBytes(Buffer.from(String(p.payload?.transaction ?? ''), 'base64'));
    } catch {
      return { ok: false, reason: 'invalid_exact_hedera_payload_transaction' };
    }
    // 1. layout: a plain TransferTransaction paid for by the fee payer
    if (!(tx instanceof TransferTransaction)) return { ok: false, reason: 'invalid_exact_hedera_payload_transaction_type' };
    const txId = tx.transactionId;
    if (!txId?.accountId || txId.accountId.toString() !== this.opts.feePayerId) return { ok: false, reason: 'invalid_exact_hedera_fee_payer_mismatch' };
    if (this.seen.has(txId.toString())) return { ok: false, reason: 'invalid_exact_hedera_payload_replay' };
    const validStart = txId.validStart ? txId.validStart.seconds.toNumber() : 0;
    const now = Date.now() / 1000;
    if (validStart > now + 30 || validStart + tx.transactionValidDuration < now + 5) return { ok: false, reason: 'invalid_exact_hedera_payload_expired' };
    if (tx.nftTransfers.size > 0) return { ok: false, reason: 'invalid_exact_hedera_payload_extra_transfers' };

    // 2-5. one asset, nets to zero, exactly `amount` to payTo, nothing else credited, fee payer never pays
    const payTo = entityId(req.payTo) ? req.payTo : (await accountIdOf(this.opts.mirror, req.payTo));
    if (!payTo) return { ok: false, reason: 'invalid_exact_hedera_payload_recipient_mismatch' };
    const hbar = req.asset === '0.0.0';
    const moves = new Map<string, bigint>();
    for (const [account, amount] of tx.hbarTransfers) {
      const v = BigInt(amount.toTinybars().toString());
      if (!hbar && v !== 0n) return { ok: false, reason: 'invalid_exact_hedera_payload_extra_transfers' };
      if (hbar) moves.set(account.toString(), (moves.get(account.toString()) ?? 0n) + v);
    }
    for (const [token, accounts] of tx.tokenTransfers) {
      if (hbar || token.toString() !== req.asset) return { ok: false, reason: 'invalid_exact_hedera_payload_asset_mismatch' };
      for (const [account, amount] of accounts) moves.set(account.toString(), (moves.get(account.toString()) ?? 0n) + BigInt(amount.toString()));
    }
    let net = 0n;
    const payers: string[] = [];
    for (const [account, v] of moves) {
      net += v;
      if (v > 0n && account !== payTo) return { ok: false, reason: 'invalid_exact_hedera_payload_extra_transfers' };
      if (v < 0n) payers.push(account);
    }
    if (net !== 0n) return { ok: false, reason: 'invalid_exact_hedera_payload_unbalanced' };
    if ((moves.get(payTo) ?? 0n) !== BigInt(req.amount)) return { ok: false, reason: 'invalid_exact_hedera_payload_amount_mismatch' };
    if (payers.length !== 1) return { ok: false, reason: 'invalid_exact_hedera_payload_payer' };
    if (payers[0] === this.opts.feePayerId) return { ok: false, reason: 'invalid_exact_hedera_fee_payer_transferring_funds' };

    // 6. the paying account signed it
    const key = await this.publicKey(payers[0]);
    if (!key || !key.verifyTransaction(tx)) return { ok: false, reason: 'invalid_exact_hedera_payload_signature_invalid' };
    return { ok: true, tx, payer: payers[0] };
  }

  async verify(p: PaymentPayload, req: PaymentRequirements): Promise<VerifyResponse> {
    const c = await this.check(p, req);
    return c.ok ? { isValid: true, payer: c.payer } : { isValid: false, invalidReason: c.reason };
  }

  async settle(p: PaymentPayload, req: PaymentRequirements): Promise<SettleResponse> {
    const c = await this.check(p, req);
    if (!c.ok) return { success: false, errorReason: c.reason, transaction: '', network: req.network };
    const id = c.tx.transactionId!.toString();
    this.seen.add(id);
    try {
      const resp = await c.tx.execute(this.client);
      const receipt = await resp.getReceipt(this.client);
      if (receipt.status.toString() !== 'SUCCESS') return { success: false, errorReason: `transaction_${receipt.status.toString().toLowerCase()}`, transaction: id, network: req.network, payer: c.payer };
      return { success: true, transaction: id, network: req.network, payer: c.payer, amount: req.amount };
    } catch (e) {
      const msg = (e as Error).message ?? '';
      // the transfer itself failed (e.g. no balance): not pending, not retryable as is
      const status = /status: ([A-Z_]+)/.exec(msg)?.[1];
      return { success: false, errorReason: status ? `transaction_${status.toLowerCase()}` : 'settlement_pending', transaction: id, network: req.network, payer: c.payer };
    }
  }
}
