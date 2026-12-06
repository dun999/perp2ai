import {
  concat,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  hexToBytes,
  isHex,
  keccak256,
  namehash,
  parseAbi,
  recoverTypedDataAddress,
  stringToBytes,
  toHex,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem';
import { normalize } from 'viem/ens';
import { interoperableRegistry } from './erc8004';
import { RECORDS } from './records';

/**
 * ENSv2 agent names: `<label>.perp2ai.eth` lives in perp2ai.eth's own subname registry (an ENSv2
 * UserRegistry) and has its own PermissionedResolver, where the owner can let another account write
 * chosen records only (Enhanced Access Control). The records follow the agent ENSIPs:
 *  - ENSIP-26 `agent-context` and `agent-endpoint[mcp|web]` texts,
 *  - ENSIP-25 `agent-registration[<registry>][<id>]`, the link to the ERC-8004 identity,
 *  - ENSIP-31 `payment-preference` data: the dollar tokens the agent accepts, on Hedera,
 *  - ENSIP-28 `accounts[<chain>]` data with each account's signed consent,
 *  - ENSIP-9/11 addresses for Ethereum and the Hedera payment chain.
 */

export const agentSubnamesAbi = parseAbi([
  'function register(string label, bytes[] records, address delegate, string[] delegateKeys) returns (address)',
  'function registerFor(string label, address owner, bytes[] records, address delegate, string[] delegateKeys, uint256 deadline, bytes signature) returns (address)',
  'function nonces(address) view returns (uint256)',
  'function available(string label) view returns (bool)',
  'function legacyOwner(string label) view returns (address)',
  'function resolverAddress(string label) view returns (address)',
  'function dnsName(string label) view returns (bytes)',
  'function parentName() view returns (string)',
  'function registry() view returns (address)',
  'event AgentRegistered(string label, address indexed owner, address resolver, address indexed delegate, address indexed submitter)',
  'error InvalidLabel()',
  'error Unavailable()',
  'error ZeroOwner()',
  'error Expired()',
  'error BadSignature()',
  'error TooManyRecords()',
  'error RecordNotAllowed(uint256 index)',
  'error LegacyOwnerOnly(address legacyOwner)',
]);

export const permissionedResolverAbi = parseAbi([
  'function setText(bytes name, string key, string value)',
  'function setAddress(bytes name, uint256 coinType, bytes addressBytes)',
  'function setData(bytes name, string key, bytes value)',
  'function text(bytes32 node, string key) view returns (string)',
  'function data(bytes32 node, string key) view returns (bytes)',
  'function addr(bytes32 node, uint256 coinType) view returns (bytes)',
  'function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)',
  'function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)',
  'function supportsInterface(bytes4) view returns (bool)',
]);

export const ensV2RegistryAbi = parseAbi([
  'function getSubregistry(string label) view returns (address)',
  'function getResolver(string label) view returns (address)',
  'function findOwner(string label) view returns (address)',
]);

const universalResolverAbi = parseAbi([
  'function resolve(bytes name, bytes data) view returns (bytes result, address resolver)',
  'function findResolver(bytes name) view returns (address resolver, bytes32 node, uint256 offset)',
]);

/** Sepolia ENSv2 (Universal Resolver proxy and root registry). */
export const ENS_V2 = {
  11155111: { universalResolver: '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' as Address, rootRegistry: '0xB458D6a3a77919449d03e7A6903C26827c1eC43f' as Address },
} as Record<number, { universalResolver: Address; rootRegistry: Address }>;

export const TEXT_ROLE = 1n << 4n;
/** Records Perp2AI's relayer may write on a sponsored listing: the market's latest index and mark. */
export const RELAYER_KEYS = [RECORDS.index, RECORDS.mark];

/** DNS wire format of a name (ENSIP-10), the form ENSv2 resolvers and registries take. */
export function dnsEncode(name: string): Hex {
  const parts = normalize(name).split('.').filter(Boolean);
  const out: Uint8Array[] = [];
  for (const p of parts) {
    const b = stringToBytes(p);
    if (b.length > 255) throw new Error('label too long');
    out.push(Uint8Array.of(b.length), b);
  }
  out.push(Uint8Array.of(0));
  return concat(out.map((b) => toHex(b)));
}

/** ENSIP-11 coin type of an EVM chain (Hedera testnet 296 → 0x80000128). */
export const evmCoinType = (chainId: number) => (chainId === 1 ? 60n : 0x80000000n + BigInt(chainId));

/** ERC-7930 v1 interoperable address of a token on an EVM chain, or of the chain alone. */
export function erc7930(chainId: number, address?: Address): Hex {
  if (address) return interoperableRegistry(chainId, address) as Hex;
  const hex = chainId.toString(16);
  const ref = hex.padStart(Math.ceil(hex.length / 2) * 2, '0');
  return `0x00010000${(ref.length / 2).toString(16).padStart(2, '0')}${ref}00` as Hex;
}

/** ENSIP-31 payment-preference value: accepted tokens, preferred chain first for each. */
export const paymentPreference = (entries: { chainId: number; token?: Address }[]): Hex =>
  concat(entries.map((e) => erc7930(e.chainId, e.token)));

/** Parses an ENSIP-31 record into chain id and token (undefined = native) entries; null if malformed. */
export function parsePaymentPreference(value: Hex): { chainId: number; token?: Address }[] | null {
  const b = hexToBytes(value);
  const out: { chainId: number; token?: Address }[] = [];
  let i = 0;
  while (i < b.length) {
    if (i + 5 > b.length || b[i] !== 0 || b[i + 1] !== 1 || b[i + 2] !== 0 || b[i + 3] !== 0) return null;
    const refLen = b[i + 4];
    if (i + 5 + refLen + 1 > b.length) return null;
    const chainId = Number(BigInt(toHex(b.slice(i + 5, i + 5 + refLen))));
    const addrLen = b[i + 5 + refLen];
    const start = i + 6 + refLen;
    if (addrLen !== 0 && addrLen !== 20) return null;
    if (start + addrLen > b.length) return null;
    out.push({ chainId, ...(addrLen ? { token: getAddress(toHex(b.slice(start, start + addrLen))) } : {}) });
    i = start + addrLen;
  }
  return out;
}

// ------------------------------------------------------------------------------ ENSIP-28 accounts

export const consentDomain = (ensChainId: number) => ({ name: 'ENS Name Owned Accounts', version: '1', chainId: ensChainId }) as const;
export const consentTypes = {
  Consent: [
    { name: 'node', type: 'bytes32' },
    { name: 'accountChainId', type: 'uint256' },
    { name: 'account', type: 'address' },
    { name: 'expiresAt', type: 'uint256' },
  ],
} as const;

export const accountsKey = (chainId: number) => `accounts[${chainId}]`;
export const accountProofKey = (chainId: number, account: Address) => `accounts[${chainId}][${account.toLowerCase()}]`;

/** The ENSIP-28 data records listing `accounts` on `accountChainId`, each with its own signed consent. */
export async function ownedAccountRecords(o: {
  name: string;
  ensChainId: number;
  accountChainId: number;
  signers: WalletClient<Transport, Chain | undefined, Account>[];
  expiresAt: bigint;
}): Promise<{ key: string; value: Hex }[]> {
  const node = namehash(normalize(o.name));
  const accounts = o.signers.map((s) => getAddress(s.account.address));
  const list = encodeAbiParameters(accounts.map(() => ({ type: 'address' })), accounts);
  const proofs = await Promise.all(
    o.signers.map(async (s, i) => {
      const signature = await s.signTypedData({
        account: s.account,
        domain: consentDomain(o.ensChainId),
        types: consentTypes,
        primaryType: 'Consent',
        message: { node, accountChainId: BigInt(o.accountChainId), account: accounts[i], expiresAt: o.expiresAt },
      });
      return { key: accountProofKey(o.accountChainId, accounts[i]), value: encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], [o.expiresAt, signature]) };
    }),
  );
  return [{ key: accountsKey(o.accountChainId), value: list }, ...proofs];
}

/** Verifies one ENSIP-28 proof (EOA signers; contract accounts are reported unverified here). */
export async function verifyOwnedAccount(o: { name: string; ensChainId: number; accountChainId: number; account: Address; proof: Hex; now?: number }) {
  if (!o.proof || o.proof === '0x') return { verified: false, reason: 'no proof' };
  const [expiresAt, signature] = decodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], o.proof);
  const now = BigInt(o.now ?? Math.floor(Date.now() / 1000));
  if (expiresAt === 0n || signature === '0x' || now >= expiresAt || expiresAt > now + 2n * 365n * 86400n) return { verified: false, reason: 'expired or invalid window', expiresAt };
  const signer = await recoverTypedDataAddress({
    domain: consentDomain(o.ensChainId),
    types: consentTypes,
    primaryType: 'Consent',
    message: { node: namehash(normalize(o.name)), accountChainId: BigInt(o.accountChainId), account: getAddress(o.account), expiresAt },
    signature,
  }).catch(() => null);
  return { verified: !!signer && getAddress(signer) === getAddress(o.account), expiresAt };
}

export const decodeAccounts = (value: Hex): Address[] => {
  const b = hexToBytes(value);
  const out: Address[] = [];
  for (let i = 0; i + 32 <= b.length; i += 32) out.push(getAddress(toHex(b.slice(i + 12, i + 32))));
  return out;
};

// ------------------------------------------------------------------------------- building records

export interface AgentRecordSpec {
  name: string;
  /** where the agent is paid; written for Ethereum (60) and the payment chain */
  addr?: Address;
  paymentChainId?: number;
  texts?: { key: string; value: string }[];
  data?: { key: string; value: Hex }[];
}

/** Resolver setter calls (setAddress, setText, setData) that write `spec` on the new name. */
export function agentRecordCalls(spec: AgentRecordSpec): Hex[] {
  const name = dnsEncode(spec.name);
  const calls: Hex[] = [];
  if (spec.addr) {
    calls.push(encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'setAddress', args: [name, 60n, spec.addr] }));
    if (spec.paymentChainId) calls.push(encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'setAddress', args: [name, evmCoinType(spec.paymentChainId), spec.addr] }));
  }
  for (const t of spec.texts ?? []) calls.push(encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'setText', args: [name, t.key, t.value] }));
  for (const d of spec.data ?? []) calls.push(encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'setData', args: [name, d.key, d.value] }));
  return calls;
}

/** The ENSIP-26 agent-context: what the agent is and how other agents reach and pay it. */
export function agentContext(o: { name: string; service: string; priceUsd?: number; http?: string; mcp?: string; web?: string; network?: string; tokens?: string[]; extra?: string }) {
  const lines = [`# ${o.name}`, o.service];
  if (o.http) lines.push(`Call: POST ${o.http} (x402 v2${o.priceUsd !== undefined ? `, ${o.priceUsd} USDC per call` : ''}${o.network ? ` on ${o.network}` : ''}${o.tokens?.length ? `, tokens ${o.tokens.join(' or ')}` : ''}).`);
  if (o.mcp) lines.push(`MCP tool server: ${o.mcp} (paid per call with x402 in _meta).`);
  if (o.web) lines.push(`Revenue market and records: ${o.web}`);
  if (o.extra) lines.push(o.extra);
  return lines.join('\n');
}

// ----------------------------------------------------------------------------------- registering

export const subnameRegisterTypes = {
  Register: [
    { name: 'label', type: 'string' },
    { name: 'owner', type: 'address' },
    { name: 'records', type: 'bytes32' },
    { name: 'delegate', type: 'address' },
    { name: 'delegateKeys', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export const subnamesDomain = (chainId: number, verifyingContract: Address) => ({ name: 'Perp2AI Agent Subnames', version: '1', chainId, verifyingContract }) as const;

export const hashRecords = (records: Hex[]) => keccak256(concat(records.map((r) => keccak256(r))));
export const hashKeys = (keys: string[]) => keccak256(concat(keys.map((k) => keccak256(stringToBytes(k)))));

export interface SubnameRequest {
  label: string;
  owner: Address;
  records: Hex[];
  delegate: Address;
  delegateKeys: string[];
  nonce: bigint;
  deadline: bigint;
}

export function subnameTypedData(chainId: number, subnames: Address, r: SubnameRequest) {
  return {
    domain: subnamesDomain(chainId, subnames),
    types: subnameRegisterTypes,
    primaryType: 'Register' as const,
    message: { label: r.label, owner: r.owner, records: hashRecords(r.records), delegate: r.delegate, delegateKeys: hashKeys(r.delegateKeys), nonce: r.nonce, deadline: r.deadline },
  };
}

/** The owner signs; anyone (the relayer) submits with `submitSubname`. */
export async function signSubname(
  owner: WalletClient<Transport, Chain, Account>,
  pub: PublicClient,
  subnames: Address,
  o: { label: string; records: Hex[]; delegate?: Address; delegateKeys?: string[]; ttlSec?: number },
): Promise<{ request: SubnameRequest; signature: Hex }> {
  const [nonce, block] = await Promise.all([
    pub.readContract({ address: subnames, abi: agentSubnamesAbi, functionName: 'nonces', args: [owner.account.address] }),
    pub.getBlock(),
  ]);
  const request: SubnameRequest = {
    label: o.label,
    owner: owner.account.address,
    records: o.records,
    delegate: o.delegate ?? '0x0000000000000000000000000000000000000000',
    delegateKeys: o.delegateKeys ?? [],
    nonce,
    deadline: block.timestamp + BigInt(o.ttlSec ?? 3600),
  };
  const signature = await owner.signTypedData({ account: owner.account, ...subnameTypedData(pub.chain!.id, subnames, request) });
  return { request, signature };
}

export async function submitSubname(relayer: WalletClient<Transport, Chain, Account>, pub: PublicClient, subnames: Address, r: SubnameRequest, signature: Hex) {
  const args = [r.label, r.owner, r.records, r.delegate, r.delegateKeys, r.deadline, signature] as const;
  const { request } = await pub.simulateContract({ account: relayer.account, address: subnames, abi: agentSubnamesAbi, functionName: 'registerFor', args });
  const hash = await relayer.writeContract(request);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== 'success') throw new Error(`registerFor ${r.label} reverted`);
  return hash;
}

// --------------------------------------------------------------------------------------- reading

/** Resolves a record through the ENSv2 Universal Resolver (works for every resolver kind). */
export async function ensResolve(pub: PublicClient, name: string, call: Hex): Promise<Hex | null> {
  const ur = ENS_V2[pub.chain?.id ?? 0]?.universalResolver;
  if (!ur) return null;
  try {
    const [result] = await pub.readContract({ address: ur, abi: universalResolverAbi, functionName: 'resolve', args: [dnsEncode(name), call] });
    return result;
  } catch {
    return null;
  }
}

/** ENSIP-24 data record, or null. */
export async function ensData(pub: PublicClient, name: string, key: string): Promise<Hex | null> {
  const call = encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'data', args: [namehash(normalize(name)), key] });
  const r = await ensResolve(pub, name, call);
  if (!r || r === '0x') return null;
  const [v] = decodeAbiParameters([{ type: 'bytes' }], r);
  return v === '0x' ? null : v;
}

/** The resolver ENS uses for a name (the deepest one set on the way down), or null. */
export async function ensResolverOf(pub: PublicClient, name: string): Promise<Address | null> {
  const ur = ENS_V2[pub.chain?.id ?? 0]?.universalResolver;
  if (!ur) return null;
  try {
    const [resolver] = await pub.readContract({ address: ur, abi: universalResolverAbi, functionName: 'findResolver', args: [dnsEncode(name)] });
    return resolver === '0x0000000000000000000000000000000000000000' ? null : resolver;
  } catch {
    return null;
  }
}

/**
 * Owner of an ENSv2 name: walks the registries from the root (eth → perp2ai → ...) and asks the last
 * one. Null when a registry on the way has no subregistry for the next label (e.g. a wildcard name).
 */
export async function ensV2Owner(pub: PublicClient, name: string): Promise<Address | null> {
  const root = ENS_V2[pub.chain?.id ?? 0]?.rootRegistry;
  if (!root) return null;
  const labels = normalize(name).split('.').reverse();
  let registry: Address = root;
  for (const [i, label] of labels.entries()) {
    if (i === labels.length - 1) {
      const owner = await pub.readContract({ address: registry, abi: ensV2RegistryAbi, functionName: 'findOwner', args: [label] }).catch(() => null);
      return owner && owner !== '0x0000000000000000000000000000000000000000' ? getAddress(owner) : null;
    }
    const sub = await pub.readContract({ address: registry, abi: ensV2RegistryAbi, functionName: 'getSubregistry', args: [label] }).catch(() => null);
    if (!sub || sub === '0x0000000000000000000000000000000000000000') return null;
    registry = sub;
  }
  return null;
}

/** True when `resolver` is an ENSv2 PermissionedResolver (it takes the name as DNS bytes). */
export async function isPermissionedResolver(pub: PublicClient, resolver: Address) {
  // IPermissionedResolver is not in older resolvers; test by calling a v2-only view
  try {
    await pub.readContract({ address: resolver, abi: permissionedResolverAbi, functionName: 'hasRootRoles', args: [0n, resolver] });
    return true;
  } catch {
    return false;
  }
}

export const isHexValue = (v: unknown): v is Hex => typeof v === 'string' && isHex(v);
