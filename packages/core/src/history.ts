import { getAddress, namehash, parseAbiItem, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';
import { HOUR } from './units';

const indexUpdated = parseAbiItem(
  'event IndexUpdated(bytes32 indexed market, uint64 epoch, uint256 revenue, uint32 payers, uint8 reporters)',
);
const tradeEvent = parseAbiItem(
  'event Trade(bytes32 indexed market, address indexed taker, address indexed maker, int256 size, uint256 price, uint256 fee, uint256 mark)',
);

export interface IndexPoint {
  t: number;
  revenue: bigint;
  payers: number;
}

export interface TradePoint {
  t: number;
  taker: Address;
  maker: Address;
  size: bigint;
  price: bigint;
  mark: bigint;
  tx: Hex;
}

/** Use the submission time for both legacy hourly epochs and live epochs. */
export async function indexHistory(pub: PublicClient, oracle: Address, market: Hex, fromBlock: bigint): Promise<IndexPoint[]> {
  const logs = await pub.getLogs({ address: oracle, event: indexUpdated, args: { market }, fromBlock, toBlock: 'latest' });
  const out: IndexPoint[] = [];
  for (const l of logs) {
    out.push({ t: await blockTime(pub, l.blockNumber), revenue: l.args.revenue!, payers: Number(l.args.payers!) });
  }
  return out;
}

const blockTimes = new Map<string, number>();

async function blockTime(pub: PublicClient, blockNumber: bigint) {
  const key = `${pub.chain?.id}:${blockNumber}`;
  let t = blockTimes.get(key);
  if (t === undefined) {
    t = Number((await pub.getBlock({ blockNumber })).timestamp);
    blockTimes.set(key, t);
  }
  return t;
}

export async function tradeHistory(pub: PublicClient, perp: Address, market: Hex, fromBlock: bigint): Promise<TradePoint[]> {
  const logs = await pub.getLogs({ address: perp, event: tradeEvent, args: { market }, fromBlock, toBlock: 'latest' });
  const out: TradePoint[] = [];
  for (const l of logs) {
    const t = await blockTime(pub, l.blockNumber);
    out.push({ t, taker: l.args.taker!, maker: l.args.maker!, size: l.args.size!, price: l.args.price!, mark: l.args.mark!, tx: l.transactionHash });
  }
  return out;
}

/** Growth per day of the index over the last `hours`, from a fitted line. */
export function growthPerDay(points: IndexPoint[], hours = 48): number {
  const since = (points.at(-1)?.t ?? 0) - hours * HOUR;
  // Keep one observation per hour so a burst of payments does not dominate the fit.
  const hourly = new Map<number, IndexPoint>();
  for (const p of points) if (p.t > since) hourly.set(Math.floor(p.t / HOUR), p);
  const pts = [...hourly.values()];
  if (pts.length < 12) return 0;
  const xs = pts.map((p) => p.t / 86_400);
  const ys = pts.map((p) => Number(p.revenue));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let den = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  if (!den || !my) return 0;
  return num / den / my;
}

const fundingEvent = parseAbiItem('event FundingAccrued(bytes32 indexed market, uint64 hour, int256 premium, int256 cumFunding)');

export interface FundingPoint {
  t: number;
  /** premium charged this hour, USDC per unit (one day of revenue); + means longs paid shorts */
  premium: bigint;
  cumFunding: bigint;
}

/** Every hourly funding accrual for a market. */
export async function fundingHistory(pub: PublicClient, perp: Address, market: Hex, fromBlock: bigint): Promise<FundingPoint[]> {
  const logs = await pub.getLogs({ address: perp, event: fundingEvent, args: { market }, fromBlock, toBlock: 'latest' });
  return logs.map((l) => ({ t: Number(l.args.hour!) * HOUR, premium: l.args.premium!, cumFunding: l.args.cumFunding! }));
}

const agentRegistered = parseAbiItem(
  'event AgentRegistered(bytes32 indexed node, string label, address indexed owner, address addr, address indexed submitter)',
);

export interface RegisteredAgent {
  node: Hex;
  label: string;
  owner: Address;
  addr: Address;
  submitter: Address;
  block: bigint;
  tx: Hex;
  /** ENSv2 names: the name's own PermissionedResolver */
  resolver?: Address;
  v2?: boolean;
}

const subnameRegistered = parseAbiItem(
  'event AgentRegistered(string label, address indexed owner, address resolver, address indexed delegate, address indexed submitter)',
);
const resolverAddr = parseAbiItem('function addr(bytes32 node, uint256 coinType) view returns (bytes)');

/** The ENSv2 registrar (AgentSubnames) and the block it was deployed at. */
export interface SubnamesSource {
  subnames: Address;
  startBlock: bigint;
  parent: string;
}

/** A name issued by the ENSv2 registrar; its payment address is read from the name's own resolver. */
async function subnameRow(
  pub: PublicClient,
  parent: string,
  l: { args: { label?: string; owner?: Address; resolver?: Address; submitter?: Address }; blockNumber: bigint; transactionHash: Hex },
): Promise<RegisteredAgent> {
  const node = namehash(`${l.args.label!}.${parent}`);
  const raw = await pub.readContract({ address: l.args.resolver!, abi: [resolverAddr], functionName: 'addr', args: [node, 60n] }).catch(() => '0x' as Hex);
  const addr = raw.length === 42 && raw !== zeroAddress ? getAddress(raw) : l.args.owner!;
  return { node, label: l.args.label!, owner: l.args.owner!, addr, submitter: l.args.submitter!, block: l.blockNumber, tx: l.transactionHash, resolver: l.args.resolver!, v2: true };
}

/** One row per label: a name moved to ENSv2 replaces its earlier registration. */
function merge(legacy: RegisteredAgent[], v2: RegisteredAgent[]): RegisteredAgent[] {
  const moved = new Set(v2.map((r) => r.label));
  return [...legacy.filter((r) => !moved.has(r.label)), ...v2].sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : 0));
}

/** Every name the permissionless registrars have issued (the earlier wildcard one and the ENSv2 one), oldest first. */
export async function registeredAgents(pub: PublicClient, registrar: Address, fromBlock: bigint, v2?: SubnamesSource | null): Promise<RegisteredAgent[]> {
  const logs = await pub.getLogs({ address: registrar, event: agentRegistered, fromBlock, toBlock: 'latest' });
  const legacy = logs.map((l) => ({
    node: l.args.node!,
    label: l.args.label!,
    owner: l.args.owner!,
    addr: l.args.addr!,
    submitter: l.args.submitter!,
    block: l.blockNumber,
    tx: l.transactionHash,
  }));
  if (!v2) return legacy;
  const v2logs = await pub.getLogs({ address: v2.subnames, event: subnameRegistered, fromBlock: v2.startBlock, toBlock: 'latest' });
  return merge(legacy, await Promise.all(v2logs.map((l) => subnameRow(pub, v2.parent, l))));
}

/**
 * Incremental, chunked reader of the registrar's names, for long-running processes. Public RPCs cap
 * log ranges, so it reads at most `chunk` blocks per request and remembers where it stopped.
 */
export class RegistrarIndex {
  private next: bigint;
  private nextV2: bigint;
  private rows: RegisteredAgent[] = [];
  private v2rows: RegisteredAgent[] = [];
  private pending: Promise<RegisteredAgent[]> | null = null;

  constructor(
    private pub: PublicClient,
    private registrar: Address,
    startBlock: bigint,
    private chunk = 9_000n,
    private v2: SubnamesSource | null = null,
  ) {
    this.next = startBlock;
    this.nextV2 = v2?.startBlock ?? 0n;
  }

  /** All names so far, oldest first. Concurrent callers share one refresh. */
  all(): Promise<RegisteredAgent[]> {
    this.pending ??= this.refresh().finally(() => (this.pending = null));
    return this.pending;
  }

  private async refresh(): Promise<RegisteredAgent[]> {
    const head = await this.pub.getBlockNumber();
    while (this.next <= head) {
      const to = this.next + this.chunk - 1n < head ? this.next + this.chunk - 1n : head;
      const logs = await this.pub.getLogs({ address: this.registrar, event: agentRegistered, fromBlock: this.next, toBlock: to });
      for (const l of logs) {
        this.rows.push({ node: l.args.node!, label: l.args.label!, owner: l.args.owner!, addr: l.args.addr!, submitter: l.args.submitter!, block: l.blockNumber, tx: l.transactionHash });
      }
      this.next = to + 1n;
    }
    while (this.v2 && this.nextV2 <= head) {
      const to = this.nextV2 + this.chunk - 1n < head ? this.nextV2 + this.chunk - 1n : head;
      const logs = await this.pub.getLogs({ address: this.v2.subnames, event: subnameRegistered, fromBlock: this.nextV2, toBlock: to });
      for (const l of logs) this.v2rows.push(await subnameRow(this.pub, this.v2.parent, l));
      this.nextV2 = to + 1n;
    }
    return this.v2 ? merge(this.rows, this.v2rows) : this.rows;
  }
}
