/** Register or repair the eight demo identities. The live entry point targets Hedera testnet and Sepolia. */
import { getAddress, pad, parseEther, parseEventLogs, stringToHex, toEventSelector, zeroAddress, type Address, type Hex } from 'viem';
import {
  DEMO_AGENTS, DEMO_MAKERS, ROLES, RECORDS, AgentNamesV2, AgentNameWriterV2, RegistrarNames, agentRegistrarAbi, identityAbi, reputationAbi,
  identityHint, ensIdentityKey, labelOf, localKey, nodeOf, publicClientFor, registrationUrl, resolveIdentity,
  signRegistration, submitRegistration, updateTextsTypedData,
} from '@perp2ai/core';
import { loadDeployment, loadEnsDeployment } from '@perp2ai/core/deploy';
import { walletFor } from './lib/ctx';

const local = process.argv.includes('--local');
function env(k: string) {
  const value = process.env[k];
  if (!value) throw new Error(`missing ${k}`);
  return value;
}
const chainId = local ? 31337 : 296;
const ensChainId = local ? chainId : 11155111;
const rpc = local ? 'http://127.0.0.1:8545' : env('HEDERA_RPC_URL');
const ensRpc = local ? rpc : env('ENS_RPC_URL');
const base = (local ? `http://127.0.0.1:${process.env.WEB_PORT ?? 3000}` : env('PUBLIC_URL')).replace(/\/$/, '');
const d = loadDeployment(chainId);
const registry = d?.identityRegistry;
const ensDeployment = local ? null : loadEnsDeployment(ensChainId);
const registrar = local ? d?.registrar : ensDeployment?.registrar;
if (!registry || !registrar || !d?.reputationRegistry) throw new Error('missing registry addresses in the deployment manifests');
const pub = publicClientFor(chainId, rpc);
const ens = publicClientFor(ensChainId, ensRpc);
if (await pub.getChainId() !== chainId || await ens.getChainId() !== ensChainId) throw new Error('RPC chain ID mismatch');
const repIdentity = await pub.readContract({ address: d.reputationRegistry, abi: reputationAbi, functionName: 'getIdentityRegistry' });
if (getAddress(repIdentity) !== getAddress(registry)) throw new Error('reputation registry uses a different identity registry');
const names = ensDeployment?.subnames ? new AgentNamesV2(ens, registrar) : new RegistrarNames(ens, registrar, local ? 'local' : 'ens');
// names and records are signed by each owner and submitted by the relayer, the same gasless path agents use
const relayer = walletFor(local ? localKey(ROLES.ensRelayer) : (env('ENS_RELAYER_KEY') as Hex), ensChainId, ensRpc);
// on Hedera each owner sends its own identity transaction; thin accounts get a small top-up first
const funder = local ? null : walletFor(env('FUNDER_KEY') as Hex, chainId, rpc);
const MIN_HBAR = parseEther('1.2');
const parent = await ens.readContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'parentName' });
const roleKey = (index: number, variable: string): Hex => {
  if (local) return localKey(index);
  const k = env(variable).replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/i.test(k)) throw new Error(`invalid ${variable}`);
  return `0x${k}`;
};
const participants = [
  ...DEMO_AGENTS.map((a, i) => ({
    label: labelOf(a.name), key: roleKey(a.ownerIndex, `OWNER_KEY_${i}`),
    payment: local ? undefined : getAddress(env(`AGENT_WALLET_${i}`)),
    texts: [{ key: 'description', value: a.service }, { key: RECORDS.service, value: local ? `http://127.0.0.1:${a.port}/v1/run` : `${base}/x402/${labelOf(a.name)}/v1/run` }],
  })),
  ...DEMO_MAKERS.map((m, i) => ({ label: labelOf(m.name), key: roleKey(m.index, `MAKER_KEY_${i}`), payment: undefined,
    texts: [{ key: RECORDS.quote, value: local ? `http://127.0.0.1:${m.port}/quote` : `${base}/makers/${i}/quote` }] })),
  ...ROLES.traders.map((index, i) => ({ label: `trader-${i}`, key: roleKey(index, `TRADER_KEY_${i}`), payment: undefined, texts: [] })),
];

/** On Hedera, an identity this owner already minted for `name`, e.g. when an earlier run stopped before linking it. */
async function mintedBefore(owner: Address, name: string): Promise<bigint | undefined> {
  const mirror = process.env.HEDERA_MIRROR_URL;
  if (local || !mirror || !registry) return;
  const address = registry;
  const now = Math.floor(Date.now() / 1000);
  const q = new URLSearchParams({ topic0: toEventSelector('Registered(uint256,string,address)'), topic2: pad(owner), order: 'desc', limit: '25' });
  const r = await fetch(`${mirror}/api/v1/contracts/${registry}/results/logs?${q}&timestamp=gte:${now - 6 * 86_400}&timestamp=lte:${now}`);
  if (!r.ok) return;
  for (const l of ((await r.json()) as { logs: { topics: Hex[] }[] }).logs) {
    const id = BigInt(l.topics[1]);
    const [ens, holder] = await Promise.all([
      pub.readContract({ address, abi: identityAbi, functionName: 'getMetadata', args: [id, 'ens'] }),
      pub.readContract({ address, abi: identityAbi, functionName: 'ownerOf', args: [id] }),
    ]);
    if (ens === stringToHex(name) && getAddress(holder) === owner) return id;
  }
}

for (const participant of participants) {
  const { label, key, texts } = participant;
  const wallet = walletFor(key, chainId, rpc);
  const owner = wallet.account.address;
  const ensWallet = walletFor(key, ensChainId, ensRpc);
  const name = `${label}.${parent}`;
  const node = nodeOf(name);
  const nameOwner = await names.owner(name);
  if (!nameOwner || nameOwner === zeroAddress) {
    if (ensDeployment?.subnames) throw new Error(`Register ${name} with hedera-names.ts before linking its identity`);
    const { request, signature } = await signRegistration(ensWallet, ens, registrar, { label, addr: participant.payment ?? owner, texts });
    await submitRegistration(relayer, ens, registrar, request, signature);
  } else if (getAddress(nameOwner) !== owner) throw new Error(`${name} belongs to a different ENS owner`);
  const identity = await resolveIdentity(pub, names, chainId, registry, name);
  if (identity && getAddress(identity.owner) !== owner) throw new Error(`${name} links to another identity owner`);
  let id = identity?.agentId ?? (await mintedBefore(owner, name));
  const uri = registrationUrl(base, name);
  if (!id && funder) {
    const balance = await pub.getBalance({ address: owner });
    if (balance < MIN_HBAR) {
      const tx = await funder.sendTransaction({ to: owner, value: MIN_HBAR - balance });
      if ((await pub.waitForTransactionReceipt({ hash: tx })).status !== 'success') throw new Error(`top-up failed for ${name}`);
    }
  }
  if (!id) {
    const tx = await wallet.writeContract({ address: registry, abi: identityAbi, functionName: 'register', args: [uri, [{ metadataKey: 'ens', metadataValue: stringToHex(name) }]] });
    const r = await pub.waitForTransactionReceipt({ hash: tx });
    const event = parseEventLogs({ abi: identityAbi, eventName: 'Registered', logs: r.logs.filter(l => getAddress(l.address) === getAddress(registry)) })[0];
    if (r.status !== 'success' || !event || getAddress(event.args.owner) !== owner) throw new Error(`registration failed for ${name}`);
    id = event.args.agentId;
  } else if (identity && !identity.linked.registry) {
    throw new Error(`existing identity has different ENS metadata for ${name}`);
  } else if (identity && identity.registrationUrl !== uri) {
    const tx = await wallet.writeContract({ address: registry, abi: identityAbi, functionName: 'setAgentURI', args: [id, uri] });
    if ((await pub.waitForTransactionReceipt({ hash: tx })).status !== 'success') throw new Error('agentURI update failed');
  }
  const wanted = [{ key: ensIdentityKey(chainId, registry, id), value: '1' }, { key: identityHint, value: id.toString() }];
  const missing = [];
  for (const t of wanted) if ((await names.text(name, t.key)) !== t.value) missing.push(t);
  if (ensDeployment?.subnames) {
    const writer = new AgentNameWriterV2(ensWallet, ens, registrar);
    for (const t of missing) {
      const tx = await writer.setText(name, t.key, t.value);
      if ((await ens.waitForTransactionReceipt({ hash: tx })).status !== 'success') throw new Error(`ENS update failed for ${name}`);
    }
    console.log(`${name} linked to ERC-8004 agent ${id}`);
    continue;
  }
  // public RPCs are load-balanced: a node a block behind returns the nonce from before this run's name
  // registration and the signature no longer matches, so sign again with a fresh read
  for (let attempt = 1; missing.length; attempt++) {
    const [nonce, block] = await Promise.all([
      ens.readContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'nonces', args: [owner] }),
      ens.getBlock(),
    ]);
    const deadline = block.timestamp + 3600n;
    const signature = await ensWallet.signTypedData({ account: ensWallet.account, ...updateTextsTypedData(ensChainId, registrar, { node, owner, texts: missing, nonce, deadline }) });
    try {
      const tx = await relayer.writeContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'setTextsFor', args: [node, owner, missing, deadline, signature] });
      if ((await ens.waitForTransactionReceipt({ hash: tx })).status !== 'success') throw new Error(`ENS update failed for ${name}`);
      break;
    } catch (e) {
      if (attempt >= 4) throw e;
      await new Promise((r) => setTimeout(r, 6000));
    }
  }
  console.log(`${name} linked to ERC-8004 agent ${id}`);
}
