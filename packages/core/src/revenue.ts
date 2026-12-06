import { erc20Abi, getAddress, parseAbiItem, type Address, type PublicClient } from 'viem';
import type { PayerProfile, Payment } from './indexCalc';

interface PaymentBatch {
  payments: Payment[];
  /** Last block or mirror consensus timestamp completely scanned. */
  cursor?: string;
}

type Head = { number: bigint; timestamp: bigint };

/** Where indexers read an agent's payment records from. */
export interface RevenueSource {
  /** canonical id for a party (lowercase address, or Hedera account id) */
  partyId(address: Address): Promise<string>;
  payments(agent: Address, since: number, until: number): Promise<Payment[]>;
  paymentUpdates(agent: Address, since: number, head: Head, cursor?: string): Promise<PaymentBatch>;
  profile(party: string): Promise<PayerProfile>;
}

const transferEvent = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');

/**
 * USDC Transfer logs on an EVM chain. Used by the local stack, where every x402 payment is a real
 * USDC transfer on the local chain.
 */
export class EvmRevenue implements RevenueSource {
  private times = new Map<bigint, number>();
  constructor(
    private client: PublicClient,
    private usdc: Address,
    private fromBlock: bigint,
  ) {}

  async partyId(address: Address) {
    return address.toLowerCase();
  }

  private async ts(block: bigint) {
    let t = this.times.get(block);
    if (t === undefined) {
      t = Number((await this.client.getBlock({ blockNumber: block })).timestamp);
      this.times.set(block, t);
    }
    return t;
  }

  private async logs(args: { from?: Address; to?: Address }, fromBlock = this.fromBlock, toBlock: bigint | 'latest' = 'latest') {
    return this.client.getLogs({ address: this.usdc, event: transferEvent, args, fromBlock, toBlock });
  }

  async payments(agent: Address, since: number, until: number): Promise<Payment[]> {
    return this.readPayments(agent, since, until, this.fromBlock, 'latest');
  }

  async paymentUpdates(agent: Address, since: number, head: Head, cursor?: string): Promise<PaymentBatch> {
    const from = cursor === undefined ? this.fromBlock : BigInt(cursor) + 1n;
    if (from > head.number) return { payments: [], cursor };
    const payments = await this.readPayments(agent, since, Number(head.timestamp), from, head.number);
    return { payments, cursor: head.number.toString() };
  }

  private async readPayments(agent: Address, since: number, until: number, from: bigint, to: bigint | 'latest') {
    const logs = await this.logs({ to: getAddress(agent) }, from, to);
    const out: Payment[] = [];
    for (const l of logs) {
      const t = await this.ts(l.blockNumber);
      if (t < since || t > until || !l.args.from || l.args.value === undefined) continue;
      out.push({ from: l.args.from.toLowerCase(), to: agent.toLowerCase(), amount: l.args.value, timestamp: t, id: `${l.transactionHash}:${l.logIndex}` });
    }
    return out;
  }

  async profile(party: string): Promise<PayerProfile> {
    const who = getAddress(party);
    const [inbound, outbound] = await Promise.all([this.logs({ to: who }), this.logs({ from: who })]);
    const all = [...inbound, ...outbound];
    let firstSeen = Infinity;
    for (const l of all) firstSeen = Math.min(firstSeen, await this.ts(l.blockNumber));
    return {
      firstSeen: Number.isFinite(firstSeen) ? firstSeen : Date.now() / 1000,
      fundedBy: new Set(inbound.map((l) => l.args.from!.toLowerCase())),
      counterparties: new Set(outbound.map((l) => l.args.to!.toLowerCase())),
    };
  }
}

interface MirrorTx {
  consensus_timestamp: string;
  transaction_id: string;
  result: string;
  token_transfers?: { token_id: string; account: string; amount: number }[];
  transfers?: { account: string; amount: number }[];
  charged_tx_fee?: number;
}

/** The account that paid a transaction's fee: the prefix of its id (0.0.n-seconds-nanos). */
const feePayerOf = (tx: MirrorTx) => tx.transaction_id.split('-')[0];

/**
 * Hedera's public payment records through the mirror node REST API. USDC on Hedera is an HTS
 * token, so revenue is read from each transaction's token transfers. Every listed dollar token
 * counts (the test token and Circle's testnet USDC, both 6 decimals). An x402 facilitator pays the
 * fee of a payment it settles, so the payer is the account the tokens leave, not the fee payer.
 */
export class MirrorRevenue implements RevenueSource {
  private ids = new Map<string, string>();
  private tokens: Set<string>;
  constructor(
    private mirror: string,
    usdcTokenIds: string | string[],
  ) {
    this.tokens = new Set((Array.isArray(usdcTokenIds) ? usdcTokenIds : usdcTokenIds.split(',')).map((t) => t.trim()).filter(Boolean));
  }

  private async get<T>(path: string): Promise<T> {
    const r = await fetch(path.startsWith('http') ? path : `${this.mirror}${path}`);
    if (!r.ok) throw new Error(`mirror ${r.status} ${path}`);
    return (await r.json()) as T;
  }

  private async txs(account: string, query: string, maxPages = Infinity): Promise<MirrorTx[]> {
    const out: MirrorTx[] = [];
    let next: string | null = `/api/v1/transactions?account.id=${account}&result=success&${query}`;
    for (let i = 0; next && i < maxPages; i++) {
      const page: { transactions: MirrorTx[]; links?: { next?: string | null } } = await this.get(next);
      out.push(...page.transactions);
      next = page.links?.next ?? null;
    }
    return out;
  }

  async partyId(address: Address) {
    const key = address.toLowerCase();
    let id = this.ids.get(key);
    if (!id) {
      id = (await this.get<{ account: string }>(`/api/v1/accounts/${key}`)).account;
      this.ids.set(key, id);
    }
    return id;
  }

  async payments(agent: Address, since: number, until: number): Promise<Payment[]> {
    return (await this.readPayments(agent, since, until)).payments;
  }

  async paymentUpdates(agent: Address, since: number, head: Head, cursor?: string) {
    return this.readPayments(agent, since, Number(head.timestamp), cursor);
  }

  private async readPayments(agent: Address, since: number, until: number, cursor?: string): Promise<PaymentBatch> {
    const id = await this.partyId(agent);
    // Advance only through records the mirror has served. Its view can lag the chain tip.
    const lower = cursor && Number(cursor) >= since ? `gt:${cursor}` : `gte:${since}`;
    const txs = await this.txs(id, `transactiontype=CRYPTOTRANSFER&order=asc&limit=100&timestamp=${lower}&timestamp=lt:${until + 1}`);
    const out: Payment[] = [];
    for (const tx of txs) {
      for (const token of this.tokens) {
        const tt = (tx.token_transfers ?? []).filter((t) => t.token_id === token);
        const credit = tt.find((t) => t.account === id && t.amount > 0);
        const debits = tt.filter((t) => t.amount < 0);
        if (!credit || debits.length !== 1) continue;
        out.push({ from: debits[0].account, to: id, amount: BigInt(credit.amount), timestamp: Number(tx.consensus_timestamp.split('.')[0]), id: tx.transaction_id });
      }
    }
    return { payments: out, cursor: txs.at(-1)?.consensus_timestamp ?? cursor };
  }

  async profile(party: string): Promise<PayerProfile> {
    const acct = await this.get<{ created_timestamp: string }>(`/api/v1/accounts/${party}`);
    const earliest = await this.txs(party, 'order=asc&limit=25', 1);
    const recent = await this.txs(party, 'order=desc&limit=100', 1);
    const fundedBy = new Set<string>();
    for (const tx of earliest) {
      // a fee payer (an x402 facilitator, say) that moved nothing but its fee did not fund the party
      const fee = tx.charged_tx_fee ?? 0;
      const hbar = (tx.transfers ?? []).filter((m) => !(m.account === feePayerOf(tx) && -m.amount <= fee));
      const moves = [...hbar, ...(tx.token_transfers ?? [])];
      if (moves.some((m) => m.account === party && m.amount > 0)) {
        for (const m of moves) if (m.amount < 0 && m.account !== party) fundedBy.add(m.account);
      }
    }
    const counterparties = new Set<string>();
    for (const tx of recent) {
      const moves = tx.token_transfers ?? [];
      if (moves.some((m) => m.account === party && m.amount < 0)) {
        for (const m of moves) if (m.amount > 0 && m.account !== party) counterparties.add(m.account);
      }
    }
    return { firstSeen: Math.floor(Number(acct.created_timestamp)), fundedBy, counterparties };
  }
}

export { erc20Abi };
