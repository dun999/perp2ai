import { getAddress, maxUint256, parseAbi, stringToHex, type Address, type PublicClient } from 'viem';
import type { NameService } from './names';

// Shared subset of the official registry ABIs (including indexed dynamic event arguments).
export const identityAbi = parseAbi([
  'struct Entry { string metadataKey; bytes metadataValue; }',
  'function register(string agentURI, Entry[] metadata) returns (uint256 agentId)',
  'function ownerOf(uint256 agentId) view returns (address)',
  'function tokenURI(uint256 agentId) view returns (string)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
  'function getMetadata(uint256 agentId, string key) view returns (bytes)',
  'function setAgentURI(uint256 agentId, string uri)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
  'event MetadataSet(uint256 indexed agentId, string indexed indexedMetadataKey, string metadataKey, bytes metadataValue)',
]);
export const reputationAbi = parseAbi([
  'function getIdentityRegistry() view returns (address)',
  'function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)',
  'function getSummary(uint256 agentId, address[] clients, string tag1, string tag2) view returns (uint64 count, int128 value, uint8 decimals)',
  'event NewFeedback(uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex, int128 value, uint8 valueDecimals, string indexed indexedTag1, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)',
]);

/** ERC-7930 v1, eip155 namespace, minimally encoded unsigned chain reference and 20-byte address. */
export function interoperableRegistry(chainId: number, registry: Address) {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error('invalid chain ID');
  const hex = chainId.toString(16);
  const ref = hex.padStart(Math.ceil(hex.length / 2) * 2, '0');
  return '0x00010000' + (ref.length / 2).toString(16).padStart(2, '0') + ref + '14' + getAddress(registry).slice(2).toLowerCase();
}
export const ensIdentityKey = (chainId: number, registry: Address, id: bigint) =>
  `agent-registration[${interoperableRegistry(chainId, registry)}][${id}]`;
export const identityHint = 'perp2ai.agentId';
export const registryName = (chainId: number, registry: Address) => `eip155:${chainId}:${getAddress(registry)}`;
export const registrationUrl = (base: string, name: string) => `${base.replace(/\/$/, '')}/api/v1/agents/${encodeURIComponent(name)}/registration.json`;

// An ENS resolver cannot enumerate text keys. Metadata events supply candidate IDs for names
// that only publish the standard ENSIP-25 key. Both sides are always re-read for verification.
class MetadataIndex {
  private next?: bigint;
  private byName = new Map<string, Set<bigint>>();
  private refreshing?: Promise<void>;
  constructor(private pub: PublicClient, private address: Address) {}

  async candidates(name: string) {
    this.refreshing ??= this.refresh().finally(() => { this.refreshing = undefined; });
    await this.refreshing;
    return [...(this.byName.get(stringToHex(name)) ?? [])];
  }
  private async refresh() {
    const head = await this.pub.getBlockNumber({ cacheTime: 0 });
    if (this.next === undefined) {
      let low = 0n, high = head;
      while (low < high) {
        const mid = (low + high) / 2n;
        const code = await this.pub.getCode({ address: this.address, blockNumber: mid });
        if (code && code !== '0x') high = mid;
        else low = mid + 1n;
      }
      this.next = low;
    }
    while (this.next <= head) {
      const fromBlock: bigint = this.next;
      const toBlock = fromBlock + 8999n < head ? fromBlock + 8999n : head;
      const logs = await this.pub.getContractEvents({ address: this.address, abi: identityAbi, eventName: 'MetadataSet',
        args: { indexedMetadataKey: 'ens' }, strict: true, fromBlock, toBlock });
      for (const { args } of logs) {
        const ids = this.byName.get(args.metadataValue) ?? new Set<bigint>();
        ids.add(args.agentId);
        this.byName.set(args.metadataValue, ids);
      }
      this.next = toBlock + 1n;
    }
  }
}
const indexes = new WeakMap<PublicClient, Map<Address, MetadataIndex>>();

/**
 * The identity linked to an ENS name, or null. The `perp2ai.agentId` record is the fast path. Scanning
 * registry events for names without it is only practical on a local chain; on a public network it would
 * walk months of blocks inside a request, so it is off there and the record is required.
 */
export async function resolveIdentity(pub: PublicClient, ns: NameService, chainId: number, registry: Address, name: string, scan = chainId === 31337) {
  const contract = { address: registry, abi: identityAbi } as const;
  async function read(id: bigint) {
    const ens = !!await ns.text(name, ensIdentityKey(chainId, registry, id));
    const metadata = await pub.readContract({ ...contract, functionName: 'getMetadata', args: [id, 'ens'] });
    const linked = { registry: metadata === stringToHex(name), ens };
    if (!linked.registry && !ens) return null;
    const [owner, agentWallet, registrationUrl] = await Promise.all([
      pub.readContract({ ...contract, functionName: 'ownerOf', args: [id] }),
      pub.readContract({ ...contract, functionName: 'getAgentWallet', args: [id] }),
      pub.readContract({ ...contract, functionName: 'tokenURI', args: [id] }),
    ]);
    return { agentRegistry: registryName(chainId, registry), agentId: id, owner, agentWallet, registrationUrl, linked, verified: ens && linked.registry };
  }
  const hint = await ns.text(name, identityHint);
  const id = hint && /^[1-9]\d{0,77}$/.test(hint) ? BigInt(hint) : 0n;
  if (id && id <= maxUint256) {
    const fast = await read(id);
    if (fast?.verified || !scan) return fast;
  }
  if (!scan) return null;
  let byAddress = indexes.get(pub);
  if (!byAddress) indexes.set(pub, byAddress = new Map());
  let index = byAddress.get(registry);
  if (!index) byAddress.set(registry, index = new MetadataIndex(pub, registry));
  const owner = await ns.owner(name);
  let partial = null;
  for (const candidate of await index.candidates(name)) {
    const identity = await read(candidate);
    if (identity?.verified) return identity;
    if (identity && (identity.linked.ens || identity.owner.toLowerCase() === owner?.toLowerCase())) partial = identity;
  }
  return partial;
}
