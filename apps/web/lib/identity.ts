import { encodeFunctionData, getAddress, isAddress, parseEventLogs, recoverTypedDataAddress, stringToHex, type Address, type Hex } from 'viem';
import {
  HCS_LOCAL_URL, LOCAL_TOPIC, RECORDS, identityAbi, reputationAbi, registrationUrl, resolveIdentity,
  nodeOf, readTopic, oracleDomain, reportTypes, reportFromJson, type ReportMessage,
} from '@perp2ai/core';
import { REVENUE_TAG, indexOracleAbi } from '@perp2ai/core';
import { ApiError } from './api';
import { CHAIN_ID, IS_LOCAL, RPC_URL, deployment, names, pub } from './server';

function context() {
  const d = deployment();
  const ns = names();
  if (!d?.identityRegistry || !d.reputationRegistry || !ns) throw new ApiError(503, 'ERC-8004 registries or ENS unavailable');
  const base = process.env.PUBLIC_URL ?? (IS_LOCAL ? `http://127.0.0.1:${process.env.PORT ?? 3000}` : undefined);
  if (!base) throw new ApiError(503, 'PUBLIC_URL required for registration documents');
  return { d, registry: d.identityRegistry, reputation: d.reputationRegistry, ns, base };
}

export async function registrationFile(name: string) {
  const { registry, ns, base } = context();
  if (!await ns.owner(name)) throw new ApiError(404, 'unknown ENS name');
  const [description, avatar, service, quote, identity] = await Promise.all([
    ns.text(name, 'description'), ns.text(name, 'avatar'), ns.text(name, RECORDS.service), ns.text(name, RECORDS.quote),
    resolveIdentity(pub(), ns, CHAIN_ID, registry, name),
  ]);
  const web = service || quote;
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1', name, description: description || name,
    image: avatar || new URL('/brand/perp2ai-wordmark.svg', base).href,
    services: [...(web ? [{ name: 'web', endpoint: web }] : []), { name: 'ENS', endpoint: name, version: 'v1' }],
    registrations: identity ? [{ agentRegistry: identity.agentRegistry,
      // Serialize the ERC-721 uint256 as a JSON integer without rounding large IDs.
      agentId: (JSON as typeof JSON & { rawJSON(s: string): unknown }).rawJSON(identity.agentId.toString()) }] : [],
    supportedTrust: ['reputation'],
  };
}

export async function registerIdentity(name: string, from: unknown) {
  if (typeof from !== 'string' || !isAddress(from)) throw new ApiError(400, 'from must be an address');
  const { registry, ns, base } = context();
  if (!await ns.owner(name)) throw new ApiError(404, 'unknown ENS name');
  const agentURI = registrationUrl(base, name);
  const data = encodeFunctionData({ abi: identityAbi, functionName: 'register', args: [agentURI, [{ metadataKey: 'ens', metadataValue: stringToHex(name) }]] });
  return { agentURI, transaction: { to: registry, data, value: '0', rpcUrl: RPC_URL, chainId: CHAIN_ID },
    next: 'Read agentId from Registered in your receipt. POST {label, owner, agentId} to /api/v1/names/records/prepare, sign typedData, then relay via /api/v1/names/records.' };
}

/** The agent ID minted by `owner` for `name` in a registration transaction, read from its receipt. */
export async function agentIdFromTx(hash: Hex, owner: Address, name: string) {
  const registry = deployment()?.identityRegistry;
  if (!registry) throw new ApiError(503, 'identity registry unavailable');
  const r = await pub().getTransactionReceipt({ hash }).catch(() => null);
  if (!r || r.status !== 'success') throw new ApiError(404, 'registration transaction not found or failed');
  const ev = parseEventLogs({ abi: identityAbi, eventName: 'Registered', logs: r.logs.filter((l) => getAddress(l.address) === getAddress(registry)) })[0];
  if (!ev || getAddress(ev.args.owner) !== getAddress(owner)) throw new ApiError(400, 'no ERC-8004 registration by this owner in that transaction');
  const ens = await pub().readContract({ address: registry, abi: identityAbi, functionName: 'getMetadata', args: [ev.args.agentId, 'ens'] });
  if (ens !== stringToHex(name)) throw new ApiError(400, 'that identity names a different ENS name');
  return ev.args.agentId;
}

export async function identityProfile(name: string) {
  if (!deployment()?.identityRegistry) return null;
  const { d, registry, reputation, ns } = context();
  const identity = await resolveIdentity(pub(), ns, CHAIN_ID, registry, name);
  if (!identity) return null;
  const indexers = await pub().readContract({ address: d.oracle, abi: indexOracleAbi, functionName: 'indexers' });
  const [count, value, decimals] = indexers.length
    ? await pub().readContract({ address: reputation, abi: reputationAbi, functionName: 'getSummary', args: [identity.agentId, indexers, REVENUE_TAG, 'perp2ai'] })
    : [0n, 0n, 6] as const;
  return { ...identity, reputation: { tag: REVENUE_TAG, revenue: count ? value * 1000000n / (10n ** BigInt(decimals)) : null, count, indexers } };
}

export async function publishedReport(name: string, sequence: string) {
  if (!/^[1-9]\d*$/.test(sequence) || !Number.isSafeInteger(Number(sequence))) throw new ApiError(400, 'invalid HCS sequence');
  const mirror = IS_LOCAL ? HCS_LOCAL_URL : process.env.HEDERA_MIRROR_URL;
  const topic = IS_LOCAL ? LOCAL_TOPIC : process.env.HCS_TOPIC_ID;
  const d = deployment();
  if (!mirror || !topic || !d) throw new ApiError(503, 'HCS or oracle unavailable');
  const [entry] = await readTopic(mirror, topic, Number(sequence) - 1, 1);
  if (entry?.sequence !== Number(sequence)) throw new ApiError(404, 'unknown report sequence');
  try {
    const msg = JSON.parse(entry.message) as ReportMessage;
    if (msg.type === 'perp2ai.report' && msg.name === name && msg.report.market === nodeOf(name)) {
      const signer = await recoverTypedDataAddress({ domain: oracleDomain(CHAIN_ID, d.oracle), types: reportTypes,
        primaryType: 'Report', message: reportFromJson(msg.report), signature: msg.signature });
      if (signer.toLowerCase() === msg.indexer.toLowerCase()) return msg;
    }
  } catch {}
  throw new ApiError(404, 'no signed report for this name at that sequence');
}
