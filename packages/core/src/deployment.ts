import type { Address } from 'viem';

export interface Deployment {
  chainId: number;
  startBlock: number;
  identityRegistry?: Address;
  reputationRegistry?: Address;
  usdc: Address;
  oracle: Address;
  perp: Address;
  names: Address;
  /** local stack: the agent registrar on the local ENS stand-in */
  registrar?: Address;
  agentParent?: string;
}

/** The agent registrar on a real ENS chain (Sepolia or mainnet), from DeployRegistrar.s.sol. */
export interface EnsDeployment {
  chainId: number;
  startBlock: number;
  /** also the parent name's resolver, which is how ENS clients find agent names */
  registrar: Address;
  agentParent: string;
  /** ENSv2: the parent's own subname registry and the permissionless registrar that issues into it */
  userRegistry?: Address;
  subnames?: Address;
  subnamesStartBlock?: number;
}
