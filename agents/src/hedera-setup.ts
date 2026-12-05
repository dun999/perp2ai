/**
 * One-time (and re-runnable) Hedera testnet setup for a Perp2AI deployment:
 *  - derives every role's key from the operator key (deriveKey), so one secret rebuilds the set,
 *  - creates and funds the role accounts (HBAR for fees, test USDC where a role trades or pays),
 *  - creates the test USDC token (HTS, 6 decimals) and the HCS topic for indexer reports,
 *  - creates the demand side: payers funded by an "exchange" account, and the summarizer owner's
 *    sybils, early, because indexers only count payers that have existed for a while,
 *  - with SEPOLIA_KEY, funds the accounts that write ENS records on Sepolia,
 *  - writes .env (everything the deploy scripts need) and .env.server (what the server runs with:
 *    no operator, deployer or Sepolia master key), and deployments/accounts-<chainId>.json (public).
 *
 *   HEDERA_OPERATOR_ID=0.0.x HEDERA_OPERATOR_KEY=… [SEPOLIA_KEY=0x…] PUBLIC_URL=https://… pnpm --filter @perp2ai/agents hedera:setup
 */
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { AccountId, Client, Hbar, PrivateKey, TokenAssociateTransaction, TokenCreateTransaction, TokenId, TokenSupplyType, TopicCreateTransaction, TransferTransaction } from '@hashgraph/sdk';
import { createPublicClient, createWalletClient, formatEther, http, parseEther, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { DEMO_AGENTS, DEMO_MAKERS, deriveKey, labelOf, usdc } from '@perp2ai/core';
import { accountIdOf, deploymentsDir, hederaPayer, normaliseEcdsaKey } from '@perp2ai/core/node';

const CHAIN_ID = Number(process.env.HEDERA_CHAIN_ID ?? 296);
const network = CHAIN_ID === 295 ? 'mainnet' : 'testnet';
const MIRROR = process.env.HEDERA_MIRROR_URL ?? 'https://testnet.mirrornode.hedera.com';
const root = join(deploymentsDir(), '..');
const statePath = join(deploymentsDir(), `accounts-${CHAIN_ID}.json`);
const PUBLIC_URL = (process.env.PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const PAYERS = Number(process.env.PAYERS ?? 12);
const SYBILS = Number(process.env.SYBILS ?? 2);

const operatorId = process.env.HEDERA_OPERATOR_ID;
const operatorKeyRaw = process.env.HEDERA_OPERATOR_KEY;
if (!operatorId || !operatorKeyRaw) throw new Error('set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY');
const master = normaliseEcdsaKey(operatorKeyRaw);
const operatorKey = PrivateKey.fromStringECDSA(master.slice(2));
const client = (network === 'mainnet' ? Client.forMainnet() : Client.forTestnet()).setOperator(AccountId.fromString(operatorId), operatorKey);

// ------------------------------------------------------------------------------------------- roles
// Creating an account from an EVM address costs about 1 HBAR on Hedera, and so does the first token
// transfer into it (auto-association), so a funded payer costs about 2.7 HBAR all told.

interface Role {
  hbar: number;
  usd: number;
}
const sponsored = new Set(DEMO_AGENTS.filter((a) => a.sponsored).map((a) => a.name));
const ROLES: Record<string, Role> = {
  deployer: { hbar: 35, usd: 0 },
  relayer: { hbar: 20, usd: 0 },
  'indexer-0': { hbar: 3, usd: 0 },
  'indexer-1': { hbar: 3, usd: 0 },
  'indexer-2': { hbar: 3, usd: 0 },
  liquidator: { hbar: 2, usd: 0 },
  'maker-0': { hbar: 6, usd: 25_000 },
  'maker-1': { hbar: 6, usd: 25_000 },
  'trader-0': { hbar: 5, usd: 5_000 },
  'trader-1': { hbar: 5, usd: 5_000 },
  exchange: { hbar: 16, usd: 60_000 },
  'quote-buyer': { hbar: 3, usd: 500 },
  faucet: { hbar: 25, usd: 200_000 },
  // the demo agents' x402 server: pays for the record queries that confirm each payment
  x402: { hbar: 3, usd: 0 },
  ...Object.fromEntries(
    DEMO_AGENTS.flatMap((a, i) => [
      // owners of sponsored agents hedge their revenue on Hedera; the summarizer's owner also funds sybils
      [`owner-${i}`, i === DEMO_AGENTS.findIndex((d) => labelOf(d.name) === 'summarizer') ? { hbar: 8, usd: 3_000 } : sponsored.has(a.name) ? { hbar: 4, usd: 3_000 } : { hbar: 0.5, usd: 0 }],
      [`agent-${i}`, { hbar: 0.2, usd: 0 }],
    ]),
  ),
};
const key = (role: string) => deriveKey(master, role);
const addr = (k: Hex) => privateKeyToAccount(k).address;
const payerSeed = key('payers');
const payerKey = (kind: 'payer' | 'sybil', i: number) => deriveKey(payerSeed, `${kind}-${i}`);
const summarizerIdx = DEMO_AGENTS.findIndex((a) => labelOf(a.name) === 'summarizer');

// ------------------------------------------------------------------------------------------- state

interface State {
  chainId: number;
  token?: { id: string; address: Address; name: string; symbol: string };
  topic?: string;
  accounts: Record<string, { address: Address; id?: string }>;
}
const state: State = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { chainId: CHAIN_ID, accounts: {} };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');

const longZero = (id: string) => `0x${BigInt(id.split('.')[2]).toString(16).padStart(40, '0')}` as Address;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function mirrorAccount(address: string) {
  const r = await fetch(`${MIRROR}/api/v1/accounts/${address.toLowerCase()}`);
  if (!r.ok) return null;
  return (await r.json()) as { account: string; balance: { balance: number; tokens: { token_id: string; balance: number }[] } };
}

async function waitAccount(address: string) {
  for (let i = 0; i < 40; i++) {
    const id = await accountIdOf(MIRROR, address);
    if (id) return id;
    await sleep(1500);
  }
  throw new Error(`mirror node never showed ${address}`);
}

async function send(tx: TransferTransaction) {
  const resp = await tx.execute(client);
  await resp.getReceipt(client);
}

// --------------------------------------------------------------------------------- token and topic

if (!state.token) {
  const name = process.env.TOKEN_NAME ?? 'Perp2AI test USDC';
  const symbol = process.env.TOKEN_SYMBOL ?? 'tUSDC';
  const resp = await new TokenCreateTransaction()
    .setTokenName(name)
    .setTokenSymbol(symbol)
    .setDecimals(6)
    .setInitialSupply(Number(usdc(10_000_000)))
    .setSupplyType(TokenSupplyType.Infinite)
    .setTreasuryAccountId(client.operatorAccountId!)
    .setAdminKey(operatorKey.publicKey)
    .setSupplyKey(operatorKey.publicKey)
    .setTokenMemo('Perp2AI testnet money: not real USDC')
    .execute(client);
  const id = (await resp.getReceipt(client)).tokenId!.toString();
  state.token = { id, address: longZero(id), name, symbol };
  save();
  console.log(`token ${symbol} ${id} (${state.token.address})`);
}
if (!state.topic) {
  const resp = await new TopicCreateTransaction().setTopicMemo('Perp2AI signed revenue index reports').execute(client);
  state.topic = (await resp.getReceipt(client)).topicId!.toString();
  save();
  console.log(`HCS topic ${state.topic}`);
}
const token = TokenId.fromString(state.token.id);

// ---------------------------------------------------------------------------------------- funding

/** Tops `address` up to the target from the operator: HBAR first (creating the account), then tokens. */
async function fund(role: string, address: Address, target: Role) {
  let acct = await mirrorAccount(address);
  const hbar = acct ? acct.balance.balance / 1e8 : 0;
  if (hbar < target.hbar * 0.5) {
    const amount = Math.round((target.hbar - hbar) * 1e4) / 1e4;
    await send(new TransferTransaction().addHbarTransfer(client.operatorAccountId!, new Hbar(-amount)).addHbarTransfer(AccountId.fromEvmAddress(0, 0, address), new Hbar(amount)));
    console.log(`  ${role.padEnd(12)} +${amount} HBAR`);
  }
  const id = await waitAccount(address);
  state.accounts[role] = { address, id };
  if (target.usd > 0) {
    acct = await mirrorAccount(address);
    const have = BigInt(acct?.balance.tokens.find((t) => t.token_id === state.token!.id)?.balance ?? 0);
    const want = usdc(target.usd);
    if (have < want / 2n) {
      await send(new TransferTransaction().addTokenTransfer(token, client.operatorAccountId!, -Number(want - have)).addTokenTransfer(token, AccountId.fromString(id), Number(want - have)));
      console.log(`  ${role.padEnd(12)} +${Number(want - have) / 1e6} ${state.token!.symbol}`);
    }
  }
}

console.log('roles:');
for (const [role, target] of Object.entries(ROLES)) await fund(role, addr(key(role)), target);
save();

/**
 * The agents' payment wallets associate with the token themselves. Otherwise each agent's first
 * customer would pay the auto-association fee (about 1 HBAR) on top of the price.
 */
for (const role of Object.keys(ROLES).filter((r) => r.startsWith('agent-'))) {
  const a = state.accounts[role];
  const acct = await mirrorAccount(a.address);
  if (acct?.balance.tokens.some((t) => t.token_id === state.token!.id)) continue;
  if ((acct?.balance.balance ?? 0) / 1e8 < 1.3) {
    await send(new TransferTransaction().addHbarTransfer(client.operatorAccountId!, new Hbar(-1.3)).addHbarTransfer(AccountId.fromString(a.id!), new Hbar(1.3)));
  }
  const own = (network === 'mainnet' ? Client.forMainnet() : Client.forTestnet()).setOperator(AccountId.fromString(a.id!), PrivateKey.fromStringECDSA(key(role).slice(2)));
  const resp = await new TokenAssociateTransaction().setAccountId(AccountId.fromString(a.id!)).setTokenIds([token]).execute(own);
  await resp.getReceipt(own);
  own.close();
  console.log(`  ${role.padEnd(12)} associated with ${state.token!.symbol}`);
}

/** Demand side: payers funded by the exchange, sybils by the summarizer's owner. */
async function seedCustomers(kind: 'payer' | 'sybil', n: number, funderRole: string, hbar: number, usd: number) {
  const funder = hederaPayer({ network, key: key(funderRole), mirror: MIRROR });
  for (let i = 0; i < n; i++) {
    const a = addr(payerKey(kind, i));
    const acct = await mirrorAccount(a);
    if (!acct) await funder.hbar(a, hbar);
    const id = await waitAccount(a);
    const have = BigInt((acct ?? (await mirrorAccount(a)))?.balance.tokens.find((t) => t.token_id === state.token!.id)?.balance ?? 0);
    if (have < usdc(usd) / 2n) await funder.pay(a, state.token!.address, usdc(usd) - have);
    state.accounts[`${kind}-${i}`] = { address: a, id };
  }
  save();
  console.log(`${n} ${kind}s funded by ${funderRole}`);
}
await seedCustomers('payer', PAYERS, 'exchange', 0.5, 2_000);
await seedCustomers('sybil', SYBILS, `owner-${summarizerIdx}`, 0.3, 500);

// ---------------------------------------------------------------------------------------- Sepolia

const sepoliaKey = process.env.SEPOLIA_KEY as Hex | undefined;
const ensRpc = process.env.ENS_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const ensRelayerKey = sepoliaKey ? deriveKey(normaliseEcdsaKey(sepoliaKey), 'ens-relayer') : undefined;
if (sepoliaKey && ensRelayerKey) {
  const pub = createPublicClient({ chain: sepolia, transport: http(ensRpc) });
  const wallet = createWalletClient({ account: privateKeyToAccount(normaliseEcdsaKey(sepoliaKey)), chain: sepolia, transport: http(ensRpc) });
  // the gasless-registration relayer, the Hedera relayer (writes sponsored records), and owners
  // that register their own names, approve the relayer and disclose hedges
  const targets: [string, Address, string][] = [
    ['ens-relayer', addr(ensRelayerKey), '0.15'],
    ['relayer', addr(key('relayer')), '0.05'],
    ...DEMO_AGENTS.map((a, i): [string, Address, string] => [`owner-${i}`, addr(key(`owner-${i}`)), sponsored.has(a.name) ? '0.02' : '0']),
  ];
  for (const [role, to, eth] of targets) {
    if (eth === '0') continue;
    const have = await pub.getBalance({ address: to });
    if (have >= parseEther(eth) / 2n) continue;
    const hash = await wallet.sendTransaction({ to, value: parseEther(eth) - have });
    await pub.waitForTransactionReceipt({ hash });
    console.log(`  sepolia ${role.padEnd(12)} +${formatEther(parseEther(eth) - have)} ETH`);
  }
}

// ---------------------------------------------------------------------------------------- .env files

const a = state.accounts;
const lines = (server: boolean): string[] => [
  '# Generated by agents/src/hedera-setup.ts. Testnet keys derived from the operator key; never reuse them.',
  'PERP2AI_MODE=hedera',
  `HEDERA_CHAIN_ID=${CHAIN_ID}`,
  `HEDERA_RPC_URL=${process.env.HEDERA_RPC_URL ?? 'https://testnet.hashio.io/api'}`,
  `HEDERA_MIRROR_URL=${MIRROR}`,
  `HCS_TOPIC_ID=${state.topic}`,
  `USDC_TOKEN_ID=${state.token!.id}`,
  `USDC_ADDRESS=${state.token!.address}`,
  `TOKEN_NAME=${state.token!.name}`,
  '',
  `ENS_RPC_URL=${ensRpc}`,
  'ENS_CHAIN_ID=11155111',
  `AGENT_PARENT=${process.env.AGENT_PARENT ?? 'perp2ai.eth'}`,
  ...(ensRelayerKey ? [`ENS_RELAYER_KEY=${ensRelayerKey}`] : []),
  '',
  ...(server ? [] : [`PRIVATE_KEY=${key('deployer')}`]),
  `INDEXERS=${[0, 1, 2].map((i) => a[`indexer-${i}`].address).join(',')}`,
  'QUORUM=2',
  ...[0, 1, 2].flatMap((i) => [`INDEXER_KEY_${i}=${key(`indexer-${i}`)}`, `INDEXER_ID_${i}=${a[`indexer-${i}`].id}`]),
  `RELAYER_KEY=${key('relayer')}`,
  `LIQUIDATOR_KEY=${key('liquidator')}`,
  ...DEMO_MAKERS.flatMap((m, i) => [`MAKER_KEY_${i}=${key(`maker-${i}`)}`, `MAKER_NAME_${i}=${m.name}`]),
  `TRADER_KEY_0=${key('trader-0')}`,
  `TRADER_KEY_1=${key('trader-1')}`,
  ...DEMO_AGENTS.map((_, i) => `OWNER_KEY_${i}=${key(`owner-${i}`)}`),
  ...DEMO_AGENTS.map((_, i) => `AGENT_WALLET_${i}=${a[`agent-${i}`].address}`),
  `AGENT_KEY=${key('x402')}`,
  `EXCHANGE_KEY=${key('exchange')}`,
  `PAYER_SEED=${payerSeed}`,
  `PAYERS=${PAYERS}`,
  `SYBILS=${SYBILS}`,
  `QUOTE_BUYER_KEY=${key('quote-buyer')}`,
  `FAUCET_KEY=${key('faucet')}`,
  'FAUCET_USD=1000',
  'FAUCET_HBAR=0.5',
  'FAUCET_DAILY_CAP=8',
  '',
  '# testnet listing rules and gas budget',
  'MIN_ACTIVE_DAYS=1',
  'MIN_PAYER_AGE_DAYS=1',
  'HEALTH_SCHEDULE=true',
  'HEALTH_INTERVAL=43200',
  'HEALTH_BATCH=10',
  'HEALTH_GAS=800000',
  'MAX_INDEX_AGE=21600',
  'RELAY_EVERY_HOURS=4',
  'UNLISTED_EVERY_HOURS=6',
  'FUNDING_EVERY_HOURS=4',
  'TRADE_EVERY_SEC=10800',
  '',
  `PUBLIC_URL=${PUBLIC_URL}`,
  `NEXT_PUBLIC_CHAIN_ID=${CHAIN_ID}`,
  `NEXT_PUBLIC_RPC_URL=${process.env.HEDERA_RPC_URL ?? 'https://testnet.hashio.io/api'}`,
  `WEB_PORT=${process.env.WEB_PORT ?? 3000}`,
  '',
];
for (const [file, server] of [['.env', false], ['.env.server', true]] as const) {
  const p = join(root, file);
  writeFileSync(p, lines(server).join('\n'), { mode: 0o600 });
  chmodSync(p, 0o600);
}

const op = await mirrorAccount(addr(master));
console.log(`\ntoken ${state.token!.id}, topic ${state.topic}, ${Object.keys(a).length} accounts`);
console.log(`operator ${operatorId} has ${op ? (op.balance.balance / 1e8).toFixed(2) : '?'} HBAR left`);
console.log(`wrote .env, .env.server and ${statePath}`);
process.exit(0);
