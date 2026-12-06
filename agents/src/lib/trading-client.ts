import { createPublicClient, createWalletClient, http, isAddressEqual, type Address, type Hex, type LocalAccount } from 'viem';
import { localChain } from '@perp2ai/core';

export interface UnsignedTx {
  to: Address;
  data: Hex;
  value: string;
  chainId: number;
  rpcUrl: string;
}
export interface Position {
  market: string;
  size: string;
  mark: string;
  side: 'long' | 'short';
  entry: string;
  index: string;
  notional: string;
  unrealizedPnl: string;
  initialMargin: string;
  maintenanceMargin: string;
  estimatedLiquidationPrice: string | null;
  leverageWad: string | null;
  liquidatable: boolean;
  fundingAccrued: string;
  trigger: { takeProfit: string; stopLoss: string };
}
export interface Portfolio {
  address: Address;
  blockNumber: string;
  collateral: string;
  equity: string;
  initialMargin: string;
  maintenanceMargin: string;
  available: string;
  withdrawable: string;
  walletUsdc: string;
  allowance: string;
  markets: Position[];
}

/** Local example transport: pin the wallet to its configured loopback RPC and chain. */
function loopback(raw: string) {
  const u = new URL(raw);
  if (u.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.username || u.password) {
    throw new Error('expected a local HTTP URL');
  }
  return u.origin;
}

export async function tradingClient(account: LocalAccount) {
  const origin = loopback(process.env.TRADE_API_URL ?? 'http://127.0.0.1:3000');
  const rpc = loopback(process.env.TRADE_RPC_URL ?? localChain.rpcUrls.default.http[0]);
  const pub = createPublicClient({ chain: localChain, transport: http(rpc), pollingInterval: 100 });
  const wallet = createWalletClient({ account, chain: localChain, transport: http(rpc) });
  async function request<T>(path: string, body?: object): Promise<T> {
    const r = await fetch(origin + path, { method: body ? 'POST' : 'GET', redirect: 'error',
      headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const value = await r.json();
    if (!r.ok) throw new Error(`${path} (${r.status}): ${value.error ?? 'request failed'}`);
    return value as T;
  }
  const config = await request<{ chainId: number; contracts: { perp: Address; usdc: Address; identityRegistry: Address } | null }>('/api/v1');
  if (config.chainId !== localChain.id || !config.contracts || await pub.getChainId() !== localChain.id) {
    throw new Error('local markets and Anvil chain 31337 required');
  }
  const contracts = config.contracts;
  async function send(tx: UnsignedTx, to: Address) {
    if (!isAddressEqual(tx.to, to) || tx.value !== '0' || tx.chainId !== localChain.id || loopback(tx.rpcUrl) !== rpc) {
      throw new Error('unsigned transaction does not match the expected local chain or contract');
    }
    const hash = await wallet.sendTransaction({ to, data: tx.data, value: 0n });
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`transaction reverted: ${hash}`);
    return hash;
  }
  const portfolio = () => request<Portfolio>(`/api/v1/accounts/${account.address}`);
  return { request, send, portfolio, contracts, address: account.address };
}
