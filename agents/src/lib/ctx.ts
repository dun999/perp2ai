import { createWalletClient, http, nonceManager, type Account, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  chainFor,
  EnsNames,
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
  PaymentVerifier,
  networkName,
  publicClientFor,
  type Deployment,
  type NameService,
  type NameWriter,
  type Payer,
  type Publisher,
  type Verifier,
  type RevenueSource,
  DEFAULT_AGENT_PARENT,
  RegistrarIndex,
  RegistrarNameWriter,
  RegistrarNames,
  withAgentNames,
  withAgentWriter,
} from '@perp2ai/core';
import { HederaHcsPublisher, HederaPaymentVerifier, hederaPayer, loadDeployment, loadEnsDeployment, normaliseEcdsaKey } from '@perp2ai/core/node';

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
  hcs: { mirror: string; topic: string; publisher: Publisher };
  /** names issued by the permissionless agent registrar, if one is deployed */
  agentNames: { parent: string; index: RegistrarIndex } | null;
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
    names = new EnsNames(ensPub);
    nameWriter = new EnsNameWriter(walletFor(key, ensChainId, ensRpc), ensPub);
    const e = loadEnsDeployment(ensChainId);
    if (e) {
      agentNames = { parent: e.agentParent, index: new RegistrarIndex(ensPub, e.registrar, BigInt(e.startBlock)) };
      names = withAgentNames(names, new RegistrarNames(ensPub, e.registrar, 'ens'), e.agentParent);
      nameWriter = withAgentWriter(nameWriter, new RegistrarNameWriter(walletFor(key, ensChainId, ensRpc), e.registrar), e.agentParent);
    }
  }

  const revenue: RevenueSource = local
    ? new EvmRevenue(pub, dep.usdc, BigInt(dep.startBlock))
    : new MirrorRevenue(need('HEDERA_MIRROR_URL'), need('USDC_TOKEN_ID'));

  const hcs = local
    ? { mirror: HCS_LOCAL_URL, topic: LOCAL_TOPIC, publisher: new LocalHcsPublisher(HCS_LOCAL_URL) as Publisher }
    : {
        mirror: need('HEDERA_MIRROR_URL'),
        topic: need('HCS_TOPIC_ID'),
        // created on first publish, so only processes that post to HCS need an operator account
        publisher: lazyPublisher(() =>
          new HederaHcsPublisher({ network: chainId === 295 ? 'mainnet' : 'testnet', operatorId: need('HEDERA_OPERATOR_ID'), operatorKey: need('HEDERA_OPERATOR_KEY') }),
        ),
      };

  return { mode: MODE, chainId, network: networkName(chainId), pub, key, wallet, dep, names, nameWriter, revenue, hcs, agentNames, log };
}

function lazyPublisher(make: () => Publisher): Publisher {
  let p: Publisher | null = null;
  return { publish: (topic, message) => (p ??= make()).publish(topic, message) };
}

/** Pays x402 fees: ERC-20 transfers on the local chain, native HTS transfers on Hedera. */
export function payerFor(c: Ctx, key: Hex = c.key): Payer {
  if (c.mode === 'local') return evmPayer(key === c.key ? c.wallet : walletFor(key, c.chainId), c.pub);
  return hederaPayer({ network: c.chainId === 295 ? 'mainnet' : 'testnet', key, mirror: need('HEDERA_MIRROR_URL') });
}

/** Checks x402 payments: receipts on the local chain; on Hedera, transaction records from the
 *  consensus nodes (paid for by this process's account), falling back to the mirror node. */
export function verifierFor(c: Ctx): Verifier {
  if (c.mode === 'local') return new PaymentVerifier(c.pub);
  return new HederaPaymentVerifier({ network: c.chainId === 295 ? 'mainnet' : 'testnet', key: c.key, mirror: need('HEDERA_MIRROR_URL') });
}

/** Seconds an x402 payment stays valid: hours on the fast-forwarded local chain, minutes on Hedera. */
export const paymentTimeout = (c: Ctx) => (c.mode === 'local' ? 4 * 3600 : 300);

/** Polling interval: fast on the local chain, gentle on public Hedera endpoints. */
export const pace = (localMs: number, hederaMs: number) => argInt('POLL_MS', MODE === 'local' ? localMs : hederaMs);

/** What the payment token is called in x402 requirements. */
export const TOKEN_NAME = process.env.TOKEN_NAME ?? 'USD Coin';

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
