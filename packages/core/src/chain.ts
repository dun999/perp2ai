import { createPublicClient, defineChain, http, type Chain, type PublicClient } from 'viem';
import { hederaTestnet, hedera } from 'viem/chains';

export const localChain = defineChain({
  id: 31337,
  name: 'Perp2AI Local',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } },
});

export function chainFor(chainId: number, rpcUrl?: string): Chain {
  const base = chainId === 296 ? hederaTestnet : chainId === 295 ? hedera : chainId === 31337 ? localChain : null;
  if (base && !rpcUrl) return base;
  return defineChain({
    ...(base ?? { id: chainId, name: `Chain ${chainId}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 } }),
    rpcUrls: { default: { http: [rpcUrl ?? base!.rpcUrls.default.http[0]] } },
  } as Chain);
}

/** x402 network label for a chain id. */
export const networkName = (chainId: number) =>
  chainId === 296 ? 'hedera-testnet' : chainId === 295 ? 'hedera-mainnet' : chainId === 31337 ? 'perp2ai-local' : `eip155:${chainId}`;

export function publicClientFor(chainId: number, rpcUrl?: string): PublicClient {
  const chain = chainFor(chainId, rpcUrl);
  return createPublicClient({ chain, pollingInterval: chainId === 31337 ? 150 : 1500, transport: http(rpcUrl ?? chain.rpcUrls.default.http[0]) }) as PublicClient;
}

export const explorerTx = (chainId: number, hash: string) =>
  chainId === 296 ? `https://hashscan.io/testnet/transaction/${hash}` : chainId === 295 ? `https://hashscan.io/mainnet/transaction/${hash}` : null;
