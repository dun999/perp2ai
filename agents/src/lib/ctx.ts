import { createWalletClient, http, nonceManager, type Account, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  chainFor,
  EnsNames,
  AgentNameWriterV2,
  AgentNamesV2,
  EnsNameWriter,
  EvmRevenue,
  evmPayer,
  HCS_LOCAL_URL,
  LOCAL_TOPIC,
  LocalHcsPublisher,
  LocalNames,
  LocalNameWriter,
  localKey,
  MirrorRevenue,
  LocalEvmFacilitator,
  HttpFacilitator,
  FacilitatorRouter,
  hederaTokenId,
  requirements,
  networkName,
  publicClientFor,
  type Deployment,
  type NameService,
  type NameWriter,
  type Facilitator,
  type Payer,
  type PaymentRequirements,
  type Publisher,
  type RevenueSource,
  DEFAULT_AGENT_PARENT,
  RegistrarIndex,
  RegistrarNameWriter,
  RegistrarNames,
  withAgentNames,
  withAgentWriter,
} from '@perp2ai/core';
import { HederaFacilitator, HederaHcsPublisher, accountIdOf, hederaPayer, loadDeployment, loadEnsDeployment, normaliseEcdsaKey } from '@perp2ai/core/node';
import type { Address } from 'viem';

export type Mode = 'local' | 'hedera';
export const MODE: Mode = process.env.PERP2AI_MODE === 'hedera' ? 'hedera' : 'local';

export type Wallet = WalletClient<Transport, Chain, Account>;

export interface Ctx {
  mode: Mode;
  chainId: number;
  network: string;
  pub: PublicClient;
  key: Hex;
  wallet: Wallet;
  dep: Deployment;
  names: NameService;
  nameWriter: NameWriter;
  revenue: RevenueSource;
  hcs: { mirror: string; topic: string; agentTopic: string; publisher: Publisher };
  /** names issued by the permissionless agent registrar, if one is deployed */
  agentNames: { parent: string; index: RegistrarIndex } | null;
  /** client of the chain agent names live on (the local chain, or Sepolia / mainnet ENS) */
  namesPub: PublicClient;
  log: (...a: unknown[]) => void;
}

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

export function walletFor(key: Hex, chainId: number, rpcUrl?: string): Wallet {
  const chain = chainFor(chainId, rpcUrl);
  return createWalletClient({ account: privateKeyToAccount(key, { nonceManager }), chain, transport: http(rpcUrl ?? chain.rpcUrls.default.http[0]) });
}

/** Everything an agent needs, for the local stack or Hedera testnet + ENS. */
export function ctx(opts: { name: string; keyIndex: number; keyEnv?: string }): Ctx {
  const log = (...a: unknown[]) => console.log(...a);
  const local = MODE === 'local';
  const chainId = local ? 31337 : Number(process.env.HEDERA_CHAIN_ID ?? 296);
  const rpcUrl = local ? 'http://127.0.0.1:8545' : process.env.HEDERA_RPC_URL;
  const pub = publicClientFor(chainId, rpcUrl);
  const dep = loadDeployment(chainId);
  if (!dep) throw new Error(`no deployment for chain ${chainId}: run pnpm dev (local) or pnpm deploy:hedera`);
  const key = local ? localKey(opts.keyIndex) : normaliseEcdsaKey(need(opts.keyEnv ?? 'PRIVATE_KEY'));
  const wallet = walletFor(key, chainId, rpcUrl);

  let names: NameService;
  let nameWriter: NameWriter;
  let agentNames: Ctx['agentNames'] = null;
  let namesPub: PublicClient = pub;
  if (local) {
    names = new LocalNames(pub, dep.names);
    nameWriter = new LocalNameWriter(wallet, dep.names);
    if (dep.registrar) {
      const parent = dep.agentParent ?? DEFAULT_AGENT_PARENT;
      agentNames = { parent, index: new RegistrarIndex(pub, dep.registrar, BigInt(dep.startBlock)) };
      names = withAgentNames(names, new RegistrarNames(pub, dep.registrar, 'local'), parent);
      nameWriter = withAgentWriter(nameWriter, new RegistrarNameWriter(wallet, dep.registrar), parent);
    }
  } else {
    const ensChainId = Number(process.env.ENS_CHAIN_ID ?? 11155111);
    const ensRpc = need('ENS_RPC_URL');
    const ensPub = publicClientFor(ensChainId, ensRpc);
    namesPub = ensPub;
    names = new EnsNames(ensPub);
    nameWriter = new EnsNameWriter(walletFor(key, ensChainId, ensRpc), ensPub);
    const e = loadEnsDeployment(ensChainId);
    if (e) {
      // with ENSv2 set up, names are read through the Universal Resolver and written on each name's own resolver
      const v2 = e.subnames && e.subnamesStartBlock ? { subnames: e.subnames, startBlock: BigInt(e.subnamesStartBlock), parent: e.agentParent } : null;
      const ensWallet = walletFor(key, ensChainId, ensRpc);
      agentNames = { parent: e.agentParent, index: new RegistrarIndex(ensPub, e.registrar, BigInt(e.startBlock), 9_000n, v2) };
      names = withAgentNames(names, v2 ? new AgentNamesV2(ensPub, e.registrar) : new RegistrarNames(ensPub, e.registrar, 'ens'), e.agentParent);
      nameWriter = withAgentWriter(nameWriter, v2 ? new AgentNameWriterV2(ensWallet, ensPub, e.registrar) : new RegistrarNameWriter(ensWallet, e.registrar), e.agentParent);
    }
  }

  const revenue: RevenueSource = local
    ? new EvmRevenue(pub, dep.usdc, BigInt(dep.startBlock))
    : new MirrorRevenue(need('HEDERA_MIRROR_URL'), [need('USDC_TOKEN_ID'), ...extraTokenIds()]);

  const hcs = local
    ? { mirror: HCS_LOCAL_URL, topic: LOCAL_TOPIC, agentTopic: LOCAL_TOPIC, publisher: new LocalHcsPublisher(HCS_LOCAL_URL) as Publisher }
    : {
        mirror: need('HEDERA_MIRROR_URL'),
        topic: need('HCS_TOPIC_ID'),
        // agents' own activity (AI trader decisions, approvals, service P&L) on a topic of its own
        agentTopic: process.env.AGENT_TOPIC_ID ?? need('HCS_TOPIC_ID'),
        // created on first publish, so only processes that post to HCS need an operator account;
        // without HEDERA_OPERATOR_ID/KEY the process's own account pays for its messages
        publisher: lazyPublisher(async () => {
          const operatorKey = process.env.HEDERA_OPERATOR_KEY ?? key;
          const operatorId = process.env.HEDERA_OPERATOR_ID ?? (await accountIdOf(need('HEDERA_MIRROR_URL'), privateKeyToAccount(normaliseEcdsaKey(operatorKey)).address));
          if (!operatorId) throw new Error('no Hedera account to pay for HCS messages');
          return new HederaHcsPublisher({ network: chainId === 295 ? 'mainnet' : 'testnet', operatorId, operatorKey });
        }),
      };

  return { mode: MODE, chainId, network: networkName(chainId), pub, key, wallet, dep, names, nameWriter, revenue, hcs, agentNames, namesPub, log };
}

function lazyPublisher(make: () => Promise<Publisher>): Publisher {
  let p: Promise<Publisher> | null = null;
  return {
    publish: async (topic, message) => {
      p ??= make().catch((e) => {
        p = null;
        throw e;
      });
      return (await p).publish(topic, message);
    },
  };
}

/** Circle's USDC on Hedera testnet: agents accept it next to the test token. */
export const CIRCLE_TESTNET_USDC = '0.0.429274';

/** Dollar tokens besides the deployment's test token that payments and revenue count (Hedera ids). */
export function extraTokenIds(): string[] {
  const v = process.env.EXTRA_USDC_TOKEN_IDS ?? (MODE === 'hedera' && Number(process.env.HEDERA_CHAIN_ID ?? 296) === 296 ? CIRCLE_TESTNET_USDC : '');
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

/** Signs x402 payments: Hedera transfers for a facilitator to submit; ERC-20 transfers locally. */
export function payerFor(c: Ctx, key: Hex = c.key): Payer {
  if (c.mode === 'local') return evmPayer(key === c.key ? c.wallet : walletFor(key, c.chainId), c.pub);
  return hederaPayer({ network: c.chainId === 295 ? 'mainnet' : 'testnet', key, mirror: need('HEDERA_MIRROR_URL') });
}

/** Assets a payer offers, in order of preference: the test token, then the others. */
export const payAssets = (c: Ctx) => (c.mode === 'local' ? [c.dep.usdc] : [hederaTokenId(c.dep.usdc)!, ...extraTokenIds()]);

export interface Payments {
  facilitator: Facilitator;
  /** One requirement per accepted dollar token for `price` paid to `payTo`. */
  accepts(price: bigint, payTo: Address): Promise<PaymentRequirements[]>;
  /** where each asset settles, for the logs */
  routes: { asset: string; feePayer: string; via: string }[];
}

/**
 * How a server takes x402 payments. Hedera: a remote facilitator (X402_FACILITATOR_URL, Blocky402
 * by default) settles the assets it supports and pays their fees; the rest settle through this
 * process's own account (X402_FEE_PAYER_KEY, else its own key), which pays those fees.
 * X402_REMOTE_ASSETS limits what goes to the remote ("all" by default, "none" to settle everything here).
 */
export async function paymentsFor(c: Ctx): Promise<Payments> {
  if (c.mode === 'local') {
    const facilitator = new LocalEvmFacilitator(c.pub);
    return {
      facilitator,
      routes: [{ asset: c.dep.usdc, feePayer: '-', via: 'local receipts' }],
      accepts: async (price, payTo) => [requirements({ price, payTo, asset: c.dep.usdc, network: c.network, timeoutSec: 4 * 3600 })],
    };
  }
  const mirror = need('HEDERA_MIRROR_URL');
  const network = c.chainId === 295 ? 'mainnet' : 'testnet';
  const feeKey = normaliseEcdsaKey(process.env.X402_FEE_PAYER_KEY ?? c.key);
  const feeId = await accountIdOf(mirror, privateKeyToAccount(feeKey).address);
  if (!feeId) throw new Error('the x402 fee payer has no Hedera account');
  const own = new HederaFacilitator({ network, feePayerId: feeId, feePayerKey: feeKey, mirror });

  const url = process.env.X402_FACILITATOR_URL ?? (network === 'testnet' ? 'https://api.testnet.blocky402.com' : '');
  const remoteAssets = (process.env.X402_REMOTE_ASSETS ?? 'all').split(',').map((s) => s.trim());
  let remote: { facilitator: HttpFacilitator; feePayer: string } | null = null;
  if (url && url !== 'none' && remoteAssets[0] !== 'none') {
    const f = new HttpFacilitator(url);
    const fp = await f.feePayer(c.network).catch(() => null);
    if (fp) remote = { facilitator: f, feePayer: fp };
    else c.log(`x402: ${url} does not settle ${c.network}; settling payments here`);
  }
  const assets = payAssets(c);
  const routes = assets.map((asset) =>
    remote && (remoteAssets[0] === 'all' || remoteAssets.includes(asset))
      ? { asset, feePayer: remote.feePayer, via: remote.facilitator.url }
      : { asset, feePayer: feeId, via: 'own facilitator' },
  );
  const ids = new Map<string, string>();
  const accountOf = async (a: Address) => {
    const k = a.toLowerCase();
    let id = ids.get(k);
    if (!id) {
      id = (await accountIdOf(mirror, a)) ?? undefined;
      if (!id) throw new Error(`${a} has no Hedera account`);
      ids.set(k, id);
    }
    return id;
  };
  return {
    facilitator: new FacilitatorRouter([...(remote ? [{ feePayer: remote.feePayer, facilitator: remote.facilitator as Facilitator }] : []), { feePayer: feeId, facilitator: own }]),
    routes,
    async accepts(price, payTo) {
      const to = await accountOf(payTo);
      return routes.map((r) => requirements({ price, payTo: to, asset: r.asset, network: c.network, timeoutSec: 180, extra: { feePayer: r.feePayer } }));
    },
  };
}

/** Polling interval: fast on the local chain, gentle on public Hedera endpoints. */
export const pace = (localMs: number, hederaMs: number) => argInt('POLL_MS', MODE === 'local' ? localMs : hederaMs);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Chain time, which the local stack fast-forwards. */
export async function chainNow(pub: PublicClient): Promise<number> {
  return Number((await pub.getBlock()).timestamp);
}

/** Runs fn forever, logging errors instead of dying. */
export async function every(ms: number, fn: () => Promise<void>, log: (...a: unknown[]) => void = console.error) {
  for (;;) {
    try {
      await fn();
    } catch (e) {
      log('error:', (e as Error).message?.split('\n')[0]);
    }
    await sleep(ms);
  }
}

export function argInt(name: string, fallback: number): number {
  const v = process.env[name];
  return v === undefined ? fallback : Number(v);
}

/** Shared by report signers and the relayer when it reads old HCS messages. */
export function indexEpochSeconds() {
  const seconds = argInt('INDEX_EPOCH_SEC', 60);
  if (!Number.isSafeInteger(seconds) || seconds <= 0) throw new Error('INDEX_EPOCH_SEC must be a positive integer');
  return seconds;
}

/** Seeded PRNG (Park-Miller) so the demo economy is reproducible. */
export function rng(seed: number) {
  let s = seed % 2147483647 || 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export function poisson(lambda: number, rand: () => number): number {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rand();
  } while (p > L && k < 500);
  return k - 1;
}

/** The contract's named error (e.g. OpenInterestCap) from a viem error, if any. */
export function revertReason(e: unknown): string {
  let cur = e as { cause?: unknown; data?: { errorName?: string; args?: unknown[] }; shortMessage?: string; message?: string } | undefined;
  for (let i = 0; cur && i < 8; i++) {
    if (cur.data?.errorName) return `${cur.data.errorName}${cur.data.args?.length ? `(${cur.data.args.join(', ')})` : ''}`;
    cur = cur.cause as typeof cur;
  }
  const top = e as { shortMessage?: string; message?: string };
  return (top.shortMessage ?? top.message ?? String(e)).split('\n')[0];
}
