'use client';

import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  numberToHex,
  type Abi,
  type Address,
  type Chain,
  type Hash,
  type Hex,
  type PublicClient,
  type TypedDataDefinition,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ROLES, chainFor, localKey } from '@perp2ai/core';
import type { PublicConfig } from '@/lib/types';

type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };
declare global {
  interface Window {
    ethereum?: Eip1193;
  }
}

interface WalletState {
  cfg: PublicConfig;
  chain: Chain;
  pub: PublicClient;
  address: Address | null;
  kind: 'local' | 'browser' | null;
  connectLocal(): void;
  connectBrowser(): Promise<void>;
  disconnect(): void;
  write(args: { address: Address; abi: Abi; functionName: string; args: readonly unknown[] }): Promise<Hash>;
  /** Sends a transaction the API built ({ to, data }) and waits for it. */
  send(tx: { to: Address; data: Hex }): Promise<Hash>;
  /** EIP-712 signature. A browser wallet is switched to the domain's chain first, then back. */
  signTypedData(td: TypedDataDefinition & { domain: { chainId: number } }): Promise<Hex>;
}

const Ctx = createContext<WalletState | null>(null);

export function WalletProvider({ cfg, children }: { cfg: PublicConfig; children: React.ReactNode }) {
  const chain = useMemo(() => chainFor(cfg.chainId, cfg.rpcUrl), [cfg]);
  const pub = useMemo(() => createPublicClient({ chain, transport: http(cfg.rpcUrl) }) as PublicClient, [chain, cfg.rpcUrl]);
  const [wallet, setWallet] = useState<WalletClient | null>(null);
  const [address, setAddress] = useState<Address | null>(null);
  const [kind, setKind] = useState<WalletState['kind']>(null);

  /** Local stack only: a test account from anvil's public mnemonic, no extension needed. */
  const connectLocal = useCallback(() => {
    const account = privateKeyToAccount(localKey(ROLES.demoUser));
    setWallet(createWalletClient({ account, chain, transport: http(cfg.rpcUrl) }));
    setAddress(account.address);
    setKind('local');
  }, [chain, cfg.rpcUrl]);

  const connectBrowser = useCallback(async () => {
    const eth = window.ethereum;
    if (!eth) throw new Error('No browser wallet found');
    const [addr] = (await eth.request({ method: 'eth_requestAccounts' })) as Address[];
    try {
      await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(chain.id) }] });
    } catch {
      await eth.request({
        method: 'wallet_addEthereumChain',
        params: [{ chainId: numberToHex(chain.id), chainName: chain.name, nativeCurrency: chain.nativeCurrency, rpcUrls: [cfg.rpcUrl], blockExplorerUrls: chain.blockExplorers ? [chain.blockExplorers.default.url] : undefined }],
      });
    }
    setWallet(createWalletClient({ account: addr, chain, transport: custom(eth) }));
    setAddress(addr);
    setKind('browser');
  }, [chain, cfg.rpcUrl]);

  const disconnect = useCallback(() => {
    setWallet(null);
    setAddress(null);
    setKind(null);
  }, []);

  const write = useCallback<WalletState['write']>(
    async (a) => {
      if (!wallet || !wallet.account) throw new Error('Connect a wallet first');
      const hash = await wallet.writeContract({ ...a, account: wallet.account, chain } as Parameters<WalletClient['writeContract']>[0]);
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== 'success') throw new Error('Transaction reverted');
      return hash;
    },
    [wallet, pub, chain],
  );

  const send = useCallback<WalletState['send']>(
    async (tx) => {
      if (!wallet || !wallet.account) throw new Error('Connect a wallet first');
      const hash = await wallet.sendTransaction({ account: wallet.account, chain, to: tx.to, data: tx.data } as Parameters<WalletClient['sendTransaction']>[0]);
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== 'success') throw new Error('Transaction reverted');
      return hash;
    },
    [wallet, pub, chain],
  );

  const signTypedData = useCallback<WalletState['signTypedData']>(
    async (td) => {
      if (!wallet || !wallet.account) throw new Error('Connect a wallet first');
      const eth = kind === 'browser' ? window.ethereum : undefined;
      const other = !!eth && td.domain.chainId !== chain.id;
      // wallets refuse typed data whose domain chain is not the active chain
      if (other) await eth!.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(td.domain.chainId) }] });
      try {
        return await wallet.signTypedData({ ...td, account: wallet.account } as Parameters<WalletClient['signTypedData']>[0]);
      } finally {
        if (other) await eth!.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(chain.id) }] }).catch(() => undefined);
      }
    },
    [wallet, kind, chain],
  );

  const value = useMemo(
    () => ({ cfg, chain, pub, address, kind, connectLocal, connectBrowser, disconnect, write, send, signTypedData }),
    [cfg, chain, pub, address, kind, connectLocal, connectBrowser, disconnect, write, send, signTypedData],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useWallet outside WalletProvider');
  return v;
}

/** Turns contract revert data into a readable sentence. */
export function errText(e: unknown): string {
  const m = (e as { shortMessage?: string; message?: string })?.shortMessage ?? (e as Error)?.message ?? String(e);
  const named = m.match(/reverted with the following reason:\s*(.+)|Error: (\w+)\(/);
  return (named?.[1] ?? named?.[2] ?? m).split('\n')[0];
}
