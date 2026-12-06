/**
 * Gives the demo agents, market makers and traders their names under the agent parent on Sepolia ENS.
 *
 * With ENSv2 set up (deployments/ens-11155111.json has `subnames`, see contracts/script/DeploySubnames.s.sol)
 * every name lives in perp2ai.eth's own ENSv2 registry with its own PermissionedResolver:
 *  - the owner signs, the ENS relayer submits and pays the gas,
 *  - records: payment address (Ethereum and Hedera), ENSIP-26 agent-context and agent-endpoint[mcp|web],
 *    ENSIP-31 payment-preference (the dollar tokens it accepts on Hedera), ENSIP-28 accounts[296] with a
 *    consent signed by the payment account, and what the name already had (ENSIP-25 ERC-8004 link,
 *    hedge, latest index and mark),
 *  - Perp2AI's relayer may write only perp2ai.index and perp2ai.mark on the agents' names.
 * Names from the earlier wildcard registrar are moved by their owner; names already in ENSv2 are left alone.
 *
 * Without ENSv2 it registers through the earlier registrar, as before.
 *
 * Keys come from .env, or are derived like hedera-setup does from HEDERA_OPERATOR_KEY (Hedera master) and
 * SEPOLIA_KEY (ENS relayer). Optional ONLY=label,label limits the run.
 */
import { createWalletClient, getAddress, http, type Account, type Address, type Chain, type Hex, type Transport, type WalletClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import {
  DEMO_AGENTS,
  DEMO_MAKERS,
  RECORDS,
  RELAYER_KEYS,
  RegistrarNames,
  agentContext,
  agentRecordCalls,
  agentRegistrarAbi,
  agentSubnamesAbi,
  deriveKey,
  ensIdentityKey,
  ensV2Owner,
  identityHint,
  labelOf,
  nodeOf,
  ownedAccountRecords,
  paymentPreference,
  publicClientFor,
  registerAgentName,
  signRegistration,
  signSubname,
  submitRegistration,
  submitSubname,
} from '@perp2ai/core';
import { loadDeployment, loadEnsDeployment, normaliseEcdsaKey } from '@perp2ai/core/node';

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};
const master = process.env.HEDERA_OPERATOR_KEY ? normaliseEcdsaKey(process.env.HEDERA_OPERATOR_KEY) : null;
/** a key from .env, else derived from the Hedera master key exactly as hedera-setup derives it */
const keyOf = (envName: string, role: string): Hex => {
  const v = process.env[envName];
  if (v) return normaliseEcdsaKey(v);
  if (!master) throw new Error(`set ${envName} or HEDERA_OPERATOR_KEY`);
  return deriveKey(master, role);
};
const roleKey = (role: string): Hex | null => (master ? deriveKey(master, role) : null);

const rpc = env('ENS_RPC_URL');
const pub = publicClientFor(11155111, rpc);
const ens = loadEnsDeployment(11155111);
if (!ens) throw new Error('no deployments/ens-11155111.json: run pnpm deploy:names first');
const registrar = ens.registrar;
const base = env('PUBLIC_URL').replace(/\/$/, '');
type W = WalletClient<Transport, Chain, Account>;
const wallet = (k: Hex): W => createWalletClient({ account: privateKeyToAccount(k), chain: sepolia, transport: http(rpc) });
const ensRelayerKey = process.env.ENS_RELAYER_KEY
  ? normaliseEcdsaKey(process.env.ENS_RELAYER_KEY)
  : process.env.SEPOLIA_KEY
    ? deriveKey(normaliseEcdsaKey(process.env.SEPOLIA_KEY), 'ens-relayer')
    : null;
if (!ensRelayerKey) throw new Error('set ENS_RELAYER_KEY or SEPOLIA_KEY');
const relayer = wallet(ensRelayerKey);
const perpRelayer = privateKeyToAccount(keyOf('RELAYER_KEY', 'relayer')).address;
const DRY = !!process.env.DRY_RUN;
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',').map((s) => s.trim())) : null;

// ------------------------------------------------------------------------------------------ ENSv2

const HEDERA_CHAIN = 296;
const longZero = (id: string) => `0x${BigInt(id.split('.')[2]).toString(16).padStart(40, '0')}` as Address;
const tokens = [process.env.USDC_TOKEN_ID ?? '0.0.11752644', ...(process.env.EXTRA_USDC_TOKEN_IDS ?? '0.0.429274').split(',')].map((t) => t.trim()).filter(Boolean);
const legacy = new RegistrarNames(pub, registrar, 'ens');
const identityRegistry = loadDeployment(HEDERA_CHAIN)?.identityRegistry;

interface Spec {
  name: string;
  owner: W;
  /** the account paid on Hedera; it signs the ENSIP-28 consent when its key is known */
  pay: Address;
  payKey: Hex | null;
  texts: { key: string; value: string }[];
  delegate: boolean;
}

/** What the earlier registration carried and should survive the move. */
async function carried(name: string) {
  const out: { key: string; value: string }[] = [];
  for (const key of [RECORDS.hedge, RECORDS.index, RECORDS.mark, identityHint]) {
    const v = await legacy.text(name, key).catch(() => null);
    if (v) out.push({ key, value: v });
  }
  const id = out.find((t) => t.key === identityHint)?.value;
  if (id && identityRegistry) out.push({ key: ensIdentityKey(HEDERA_CHAIN, identityRegistry, BigInt(id)), value: '1' });
  return out;
}

async function moveToV2(subnames: Address, s: Spec) {
  const label = labelOf(s.name);
  if (await ensV2Owner(pub, s.name)) {
    console.log(`${s.name} already in ENSv2`);
    return;
  }
  const legacyOwner = await pub.readContract({ address: subnames, abi: agentSubnamesAbi, functionName: 'legacyOwner', args: [label] });
  if (legacyOwner !== '0x0000000000000000000000000000000000000000' && getAddress(legacyOwner) !== getAddress(s.owner.account.address)) {
    throw new Error(`${s.name} is owned by ${legacyOwner} on the earlier registrar, not by the configured key`);
  }
  const data = [{ key: 'payment-preference', value: paymentPreference(tokens.map((t) => ({ chainId: HEDERA_CHAIN, token: longZero(t) }))) }];
  if (s.payKey) {
    const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 365 * 86400);
    data.push(...(await ownedAccountRecords({ name: s.name, ensChainId: 11155111, accountChainId: HEDERA_CHAIN, signers: [wallet(s.payKey)], expiresAt })));
  }
  const records = agentRecordCalls({ name: s.name, addr: s.pay, paymentChainId: HEDERA_CHAIN, texts: [...s.texts, ...(await carried(s.name))], data });
  for (let attempt = 1; ; attempt++) {
    try {
      const { request, signature } = await signSubname(s.owner, pub, subnames, {
        label,
        records,
        delegate: s.delegate ? perpRelayer : undefined,
        delegateKeys: s.delegate ? RELAYER_KEYS : [],
      });
      if (DRY) {
        const args = [request.label, request.owner, request.records, request.delegate, request.delegateKeys, request.deadline, signature] as const;
        const gas = await pub.estimateContractGas({ account: relayer.account, address: subnames, abi: agentSubnamesAbi, functionName: 'registerFor', args });
        console.log(`${s.name}: would ${legacyOwner === '0x0000000000000000000000000000000000000000' ? 'register' : 'move'} with ${records.length} records, owner ${s.owner.account.address}, pays ${s.pay}${s.payKey ? ' (consent signed)' : ''}, gas ${gas}`);
        return;
      }
      const tx = await submitSubname(relayer, pub, subnames, request, signature);
      console.log(`${s.name}: ${legacyOwner === '0x0000000000000000000000000000000000000000' ? 'registered' : 'moved'} in ENSv2 with ${records.length} records (${tx})`);
      return;
    } catch (e) {
      // public RPCs are load-balanced: a stale node can return an old nonce, so sign again
      if (attempt >= 3) throw e;
      console.log(`${s.name}: retrying (${(e as { shortMessage?: string }).shortMessage ?? (e as Error).message.split('\n')[0]})`);
      await new Promise((r) => setTimeout(r, 8000));
    }
  }
}

async function specs(): Promise<Spec[]> {
  const out: Spec[] = [];
  for (const [i, a] of DEMO_AGENTS.entries()) {
    const label = labelOf(a.name);
    const payKey = roleKey(`agent-${i}`);
    // the payment address the name already points to wins over a derived one
    const recorded = await legacy.addr(a.name).catch(() => null);
    const pay = recorded ?? (process.env[`AGENT_WALLET_${i}`] ? getAddress(env(`AGENT_WALLET_${i}`)) : privateKeyToAccount(payKey!).address);
    const run = `${base}/x402/${label}/v1/run`;
    const mcp = `${base}/x402/${label}/mcp`;
    const web = `${base}/markets/${a.name}`;
    out.push({
      name: a.name,
      owner: wallet(keyOf(`OWNER_KEY_${i}`, `owner-${i}`)),
      pay,
      payKey: payKey && privateKeyToAccount(payKey).address === pay ? payKey : null,
      delegate: true,
      texts: [
        { key: 'description', value: a.service },
        { key: 'url', value: web },
        { key: RECORDS.service, value: run },
        { key: 'agent-endpoint[mcp]', value: mcp },
        { key: 'agent-endpoint[web]', value: web },
        {
          key: 'agent-context',
          value: agentContext({
            name: a.name,
            service: `${a.service}. Real AI work, paid per call; failed calls are not charged.`,
            http: run,
            mcp,
            web,
            network: 'hedera:testnet',
            tokens,
            extra: 'Its revenue is a Perp2AI market: anyone can go long or short on it.',
          }),
        },
      ],
    });
  }
  for (const [i, m] of DEMO_MAKERS.entries()) {
    const k = keyOf(`MAKER_KEY_${i}`, `maker-${i}`);
    const quote = `${base}/makers/${i}/quote`;
    out.push({
      name: m.name,
      owner: wallet(k),
      pay: privateKeyToAccount(k).address,
      payKey: k,
      delegate: false,
      texts: [
        { key: 'description', value: `Market maker, ${m.spreadBps / 100}% spread` },
        { key: RECORDS.quote, value: quote },
        {
          key: 'agent-context',
          value: agentContext({
            name: m.name,
            service: `Market maker for Perp2AI revenue markets, ${m.spreadBps / 100}% spread.`,
            http: quote,
            network: 'hedera:testnet',
            tokens,
            extra: 'Sells EIP-712 signed quotes over x402; a trader settles the quote on Perp2AI.',
          }),
        },
      ],
    });
  }
  for (const i of [0, 1]) {
    const k = keyOf(`TRADER_KEY_${i}`, `trader-${i}`);
    const ai = i === 0;
    const service = ai
      ? 'AI trader on Perp2AI revenue markets. Pays to test an agent before trading; limits are enforced in code; every decision and its reason is published on Hedera Consensus Service.'
      : 'Rule-based trader on Perp2AI revenue markets.';
    out.push({
      name: `trader-${i}.perp2ai.eth`,
      owner: wallet(k),
      pay: privateKeyToAccount(k).address,
      payKey: k,
      delegate: false,
      texts: [
        { key: 'description', value: ai ? 'AI trader' : 'Rule-based trader' },
        { key: 'agent-context', value: agentContext({ name: `trader-${i}.perp2ai.eth`, service, web: `${base}/markets` }) },
      ],
    });
  }
  return only ? out.filter((s) => only.has(labelOf(s.name))) : out;
}

if (ens.subnames) {
  const bal = await pub.getBalance({ address: relayer.account.address });
  console.log(`ENS relayer ${relayer.account.address}: ${Number(bal) / 1e18} ETH; Perp2AI relayer ${perpRelayer}`);
  for (const s of await specs()) await moveToV2(ens.subnames, s);
  process.exit(0);
}

// ------------------------------------------------------------------- earlier wildcard registrar

const taken = async (label: string) => !(await pub.readContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'available', args: [label] }));

for (const [i, a] of DEMO_AGENTS.entries()) {
  const label = labelOf(a.name);
  const owner = wallet(keyOf(`OWNER_KEY_${i}`, `owner-${i}`));
  const req = {
    label,
    addr: env(`AGENT_WALLET_${i}`) as Hex,
    texts: [
      { key: RECORDS.service, value: `${base}/x402/${label}/v1/run` },
      { key: 'description', value: a.service },
      { key: 'url', value: `${base}/markets/${a.name}` },
    ],
  };
  if (await taken(label)) {
    console.log(`${a.name} already registered`);
  } else if (a.sponsored) {
    await registerAgentName(owner, pub, registrar, req);
    console.log(`${a.name} registered by its owner ${owner.account.address}`);
  } else {
    const { request, signature } = await signRegistration(owner, pub, registrar, req);
    const tx = await submitRegistration(relayer, pub, registrar, request, signature);
    console.log(`${a.name} signed by ${owner.account.address}, relayed in ${tx}`);
  }
  if (a.sponsored) {
    const ok = await pub.readContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'isDelegate', args: [nodeOf(a.name), perpRelayer] });
    if (!ok) {
      const hash = await owner.writeContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'approve', args: [nodeOf(a.name), perpRelayer, true] });
      await pub.waitForTransactionReceipt({ hash });
      console.log(`  ${a.name}: Perp2AI relayer may write its market records`);
    }
  }
}

for (const [i, m] of DEMO_MAKERS.entries()) {
  const label = labelOf(m.name);
  if (await taken(label)) {
    console.log(`${m.name} already registered`);
    continue;
  }
  const maker = wallet(keyOf(`MAKER_KEY_${i}`, `maker-${i}`));
  const { request, signature } = await signRegistration(maker, pub, registrar, {
    label,
    addr: maker.account.address,
    texts: [{ key: RECORDS.quote, value: `${base}/makers/${i}/quote` }, { key: 'description', value: `Market maker, ${m.spreadBps / 100}% spread` }],
  });
  const tx = await submitRegistration(relayer, pub, registrar, request, signature);
  console.log(`${m.name} signed by ${maker.account.address}, relayed in ${tx}`);
}
process.exit(0);
