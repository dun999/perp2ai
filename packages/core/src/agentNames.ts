import { namehash, type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from 'viem';
import { agentRegistrarAbi } from './abis';

/**
 * Permissionless agent names: any agent claims `<label>.perp2ai.eth` from the AgentRegistrar, either
 * in its own transaction or by signing an EIP-712 request that a relayer submits for it.
 */
export const DEFAULT_AGENT_PARENT = 'perp2ai.eth';

export interface AgentText {
  key: string;
  value: string;
}

export const registerTypes = {
  Register: [
    { name: 'label', type: 'string' },
    { name: 'owner', type: 'address' },
    { name: 'addr', type: 'address' },
    { name: 'texts', type: 'Text[]' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  Text: [
    { name: 'key', type: 'string' },
    { name: 'value', type: 'string' },
  ],
} as const;

export const registrarDomain = (chainId: number, verifyingContract: Address) =>
  ({ name: 'Perp2AI Agent Names', version: '1', chainId, verifyingContract }) as const;

/** ENSIP-11 coin type for an EVM chain, e.g. Hedera testnet (296) -> 2147483944. */
export const evmCoinType = (chainId: number) => BigInt((0x80000000 | chainId) >>> 0);

export const MAX_AGENT_TEXTS = 12;

/** Same rule as AgentRegistrar.validLabel: 3-63 of a-z 0-9 -, no hyphen at the ends or in positions 3-4. */
export function validLabel(label: string): boolean {
  if (label.length < 3 || label.length > 63) return false;
  if (!/^[a-z0-9-]+$/.test(label)) return false;
  if (label.startsWith('-') || label.endsWith('-')) return false;
  if (label[2] === '-' && label[3] === '-') return false;
  return true;
}

export const agentName = (label: string, parent = DEFAULT_AGENT_PARENT) => `${label}.${parent}`;
export const labelOf = (name: string) => name.split('.')[0];

export interface RegisterRequest {
  label: string;
  owner: Address;
  addr: Address;
  texts: AgentText[];
  nonce: bigint;
  deadline: bigint;
}

/** The EIP-712 payload an agent signs to have its name registered for it. */
export function registrationTypedData(chainId: number, registrar: Address, req: RegisterRequest) {
  return {
    domain: registrarDomain(chainId, registrar),
    types: registerTypes,
    primaryType: 'Register' as const,
    message: req,
  };
}

/** Claims a name in the agent's own transaction. */
export async function registerAgentName(
  wallet: WalletClient<Transport, Chain, Account>,
  pub: PublicClient,
  registrar: Address,
  o: { label: string; addr: Address; texts: AgentText[] },
): Promise<{ hash: Hex; node: Hex }> {
  const hash = await wallet.writeContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'register', args: [o.label, o.addr, o.texts] });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`register ${o.label} reverted`);
  const parent = await pub.readContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'parentName' });
  return { hash, node: namehash(agentName(o.label, parent)) };
}

/** Signs a registration request with the agent's key. Anyone can submit it with `submitRegistration`. */
export async function signRegistration(
  wallet: WalletClient<Transport, Chain, Account>,
  pub: PublicClient,
  registrar: Address,
  o: { label: string; addr: Address; texts: AgentText[]; ttlSec?: number },
): Promise<{ request: RegisterRequest; signature: Hex }> {
  const owner = wallet.account.address;
  const [nonce, block] = await Promise.all([
    pub.readContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'nonces', args: [owner] }),
    pub.getBlock(),
  ]);
  const request: RegisterRequest = { label: o.label, owner, addr: o.addr, texts: o.texts, nonce, deadline: block.timestamp + BigInt(o.ttlSec ?? 3600) };
  const signature = await wallet.signTypedData({ account: wallet.account, ...registrationTypedData(pub.chain!.id, registrar, request) });
  return { request, signature };
}

/** Submits a signed registration; the relayer pays the gas, the signer owns the name. */
export async function submitRegistration(
  relayer: WalletClient<Transport, Chain, Account>,
  pub: PublicClient,
  registrar: Address,
  req: Omit<RegisterRequest, 'nonce'>,
  signature: Hex,
): Promise<Hex> {
  const args = [req.label, req.owner, req.addr, req.texts, req.deadline, signature] as const;
  await pub.simulateContract({ account: relayer.account, address: registrar, abi: agentRegistrarAbi, functionName: 'registerFor', args });
  const hash = await relayer.writeContract({ address: registrar, abi: agentRegistrarAbi, functionName: 'registerFor', args });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`registerFor ${req.label} reverted`);
  return hash;
}

export function updateTextsTypedData(chainId: number, registrar: Address, message: {
  node: Hex; owner: Address; texts: AgentText[]; nonce: bigint; deadline: bigint;
}) {
  return { domain: registrarDomain(chainId, registrar), primaryType: 'UpdateTexts' as const, message,
    types: { Text: registerTypes.Text, UpdateTexts: [
      { name: 'node', type: 'bytes32' }, { name: 'owner', type: 'address' }, { name: 'texts', type: 'Text[]' },
      { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
    ] } as const };
}
