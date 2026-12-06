import {
  decodeAbiParameters,
  encodeFunctionData,
  getAddress,
  namehash,
  zeroAddress,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem';
import { normalize } from 'viem/ens';
import { agentRegistrarAbi, nameRegistryAbi } from './abis';
import { dnsEncode, ensResolve, ensResolverOf, ensV2Owner, permissionedResolverAbi } from './ensv2';

/** Read side of ENS as Perp2AI uses it. */
export interface NameService {
  kind: 'local' | 'ens';
  owner(name: string): Promise<Address | null>;
  addr(name: string): Promise<Address | null>;
  text(name: string, key: string): Promise<string | null>;
}

/** Write side: Perp2AI writes records on sponsored listings; agents publish their endpoints. */
export interface NameWriter {
  setText(name: string, key: string, value: string): Promise<Hex>;
}

export const nodeOf = (name: string): Hex => namehash(normalize(name));
const nz = (a: Address | null | undefined) => (a && a !== zeroAddress ? getAddress(a) : null);

/** The local stack's ENS stand-in (same records, deployed on the local chain). */
export class LocalNames implements NameService {
  kind = 'local' as const;
  constructor(
    private client: PublicClient,
    private registry: Address,
  ) {}

  async owner(name: string) {
    return nz(await this.client.readContract({ address: this.registry, abi: nameRegistryAbi, functionName: 'owner', args: [nodeOf(name)] }));
  }
  async addr(name: string) {
    return nz(await this.client.readContract({ address: this.registry, abi: nameRegistryAbi, functionName: 'addr', args: [nodeOf(name)] }));
  }
  async text(name: string, key: string) {
    const v = await this.client.readContract({ address: this.registry, abi: nameRegistryAbi, functionName: 'text', args: [nodeOf(name), key] });
    return v || null;
  }
}

export class LocalNameWriter implements NameWriter {
  constructor(
    private wallet: WalletClient<Transport, Chain, Account>,
    private registry: Address,
  ) {}
  setText(name: string, key: string, value: string) {
    return this.wallet.writeContract({ address: this.registry, abi: nameRegistryAbi, functionName: 'setText', args: [nodeOf(name), key, value] });
  }
}

const ENS_REGISTRY: Address = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e';
const registryAbi = [
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [{ name: 'node', type: 'bytes32' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'resolver', stateMutability: 'view', inputs: [{ name: 'node', type: 'bytes32' }], outputs: [{ type: 'address' }] },
] as const;
const resolverAbi = [
  {
    type: 'function',
    name: 'setText',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'node', type: 'bytes32' },
      { name: 'key', type: 'string' },
      { name: 'value', type: 'string' },
    ],
    outputs: [],
  },
] as const;

/** Real ENS (mainnet or Sepolia), read through viem's universal resolver support. */
export class EnsNames implements NameService {
  kind = 'ens' as const;
  constructor(private client: PublicClient) {}

  async owner(name: string) {
    return nz(await this.client.readContract({ address: ENS_REGISTRY, abi: registryAbi, functionName: 'owner', args: [nodeOf(name)] }));
  }
  async addr(name: string) {
    return nz(await this.client.getEnsAddress({ name: normalize(name) }));
  }
  async text(name: string, key: string) {
    return (await this.client.getEnsText({ name: normalize(name), key })) ?? null;
  }
}

export class EnsNameWriter implements NameWriter {
  constructor(
    private wallet: WalletClient<Transport, Chain, Account>,
    private client: PublicClient,
  ) {}
  async setText(name: string, key: string, value: string) {
    const node = nodeOf(name);
    const resolver = await this.client.readContract({ address: ENS_REGISTRY, abi: registryAbi, functionName: 'resolver', args: [node] });
    return this.wallet.writeContract({ address: resolver, abi: resolverAbi, functionName: 'setText', args: [node, key, value] });
  }
}

/** Agent names served by the AgentRegistrar (it is the parent's resolver, so ENS clients see the same). */
export class RegistrarNames implements NameService {
  constructor(
    private client: PublicClient,
    private registrar: Address,
    public kind: 'local' | 'ens',
  ) {}

  async owner(name: string) {
    return nz(await this.client.readContract({ address: this.registrar, abi: agentRegistrarAbi, functionName: 'ownerOf', args: [nodeOf(name)] }));
  }
  async addr(name: string) {
    return nz(await this.client.readContract({ address: this.registrar, abi: agentRegistrarAbi, functionName: 'addr', args: [nodeOf(name)] }));
  }
  async text(name: string, key: string) {
    const v = await this.client.readContract({ address: this.registrar, abi: agentRegistrarAbi, functionName: 'text', args: [nodeOf(name), key] });
    return v || null;
  }
}

export class RegistrarNameWriter implements NameWriter {
  constructor(
    private wallet: WalletClient<Transport, Chain, Account>,
    private registrar: Address,
  ) {}
  setText(name: string, key: string, value: string) {
    return this.wallet.writeContract({ address: this.registrar, abi: agentRegistrarAbi, functionName: 'setText', args: [nodeOf(name), key, value] });
  }
}

/**
 * Agent names on ENS with ENSv2: a name moved to (or claimed in) perp2ai.eth's ENSv2 registry has its
 * own resolver; the rest are served by the earlier wildcard registrar. Records are read through the
 * Universal Resolver, which finds the right resolver for either kind.
 */
export class AgentNamesV2 implements NameService {
  kind = 'ens' as const;
  private legacy: RegistrarNames;
  constructor(
    private client: PublicClient,
    registrar: Address,
  ) {
    this.legacy = new RegistrarNames(client, registrar, 'ens');
  }
  async owner(name: string) {
    return (await ensV2Owner(this.client, name)) ?? this.legacy.owner(name);
  }
  async addr(name: string) {
    const r = await ensResolve(this.client, name, encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'addr', args: [nodeOf(name), 60n] }));
    if (!r) return this.legacy.addr(name);
    const [raw] = decodeAbiParameters([{ type: 'bytes' }], r);
    return raw.length === 42 ? nz(raw as Address) : this.legacy.addr(name);
  }
  async text(name: string, key: string) {
    const r = await ensResolve(this.client, name, encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'text', args: [nodeOf(name), key] }));
    if (!r) return this.legacy.text(name, key);
    const [v] = decodeAbiParameters([{ type: 'string' }], r);
    return v || null;
  }
}

/**
 * Writes on agent names: through the name's own ENSv2 resolver when it has one (the writer must hold the
 * setter role for that key), else through the earlier registrar.
 */
export class AgentNameWriterV2 implements NameWriter {
  private legacy: RegistrarNameWriter;
  constructor(
    private wallet: WalletClient<Transport, Chain, Account>,
    private client: PublicClient,
    private registrar: Address,
  ) {
    this.legacy = new RegistrarNameWriter(wallet, registrar);
  }
  async setText(name: string, key: string, value: string) {
    const resolver = await ensResolverOf(this.client, name);
    if (!resolver || getAddress(resolver) === getAddress(this.registrar)) return this.legacy.setText(name, key, value);
    return this.wallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: 'setText', args: [dnsEncode(name), key, value] });
  }
}

/** `<label>.<parent>` goes to the registrar, every other name to the base service. */
const isAgentName = (name: string, parent: string) => {
  const n = name.toLowerCase();
  return n.endsWith(`.${parent}`) && !n.slice(0, -parent.length - 1).includes('.');
};

export function withAgentNames(base: NameService, agents: NameService, parent: string): NameService {
  const pick = (name: string) => (isAgentName(name, parent) ? agents : base);
  return {
    kind: base.kind,
    owner: (name) => pick(name).owner(name),
    addr: (name) => pick(name).addr(name),
    text: (name, key) => pick(name).text(name, key),
  };
}

export function withAgentWriter(base: NameWriter, agents: NameWriter, parent: string): NameWriter {
  return { setText: (name, key, value) => (isAgentName(name, parent) ? agents : base).setText(name, key, value) };
}
