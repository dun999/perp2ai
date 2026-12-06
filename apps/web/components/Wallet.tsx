'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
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
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { ROLES, chainFor, localKey } from '@perp2ai/core';
import type { PublicConfig } from '@/lib/types';

type Eip1193 = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, fn: (...a: unknown[]) => void): void;
  removeListener?(event: string, fn: (...a: unknown[]) => void): void;
};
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
  send(tx: { to: Address; data: Hex; chainId?: number }): Promise<Hash>;
  /** EIP-712 signature. A browser wallet is switched to the domain's chain first, then back. */
  signTypedData(td: TypedDataDefinition & { domain: { chainId: number } }): Promise<Hex>;
}

const Ctx = createContext<WalletState | null>(null);

/** Which wallet was connected, so a refresh reconnects without asking again. */
const REMEMBER = 'perp2ai.wallet';
const remember = (kind: 'local' | 'browser' | null) => {
  try {
    if (kind) localStorage.setItem(REMEMBER, kind);
    else localStorage.removeItem(REMEMBER);
  } catch {
    /* storage blocked: connect again after a refresh */
  }
};
const remembered = () => {
  try {
    return localStorage.getItem(REMEMBER);
  } catch {
    return null;
  }
};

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
    remember('local');
  }, [chain, cfg.rpcUrl]);

  const adoptAccount = useCallback(
    (addr: Address) => {
      setWallet(createWalletClient({ account: addr, chain, transport: custom(window.ethereum!) }));
      setAddress(addr);
      setKind('browser');
    },
    [chain],
  );

  /** The wallet must be on this app's chain before it signs a transaction. */
  const ensureChain = useCallback(async () => {
    const eth = window.ethereum;
    if (!eth) return;
    if (Number(await eth.request({ method: 'eth_chainId' })) === chain.id) return;
    try {
      await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(chain.id) }] });
    } catch {
      await eth.request({
        method: 'wallet_addEthereumChain',
        params: [{ chainId: numberToHex(chain.id), chainName: chain.name, nativeCurrency: chain.nativeCurrency, rpcUrls: [cfg.rpcUrl], blockExplorerUrls: chain.blockExplorers ? [chain.blockExplorers.default.url] : undefined }],
      });
    }
  }, [chain, cfg.rpcUrl]);

  const connectBrowser = useCallback(async () => {
    const eth = window.ethereum;
    if (!eth) throw new Error('No browser wallet found');
    const [addr] = (await eth.request({ method: 'eth_requestAccounts' })) as Address[];
    await ensureChain();
    adoptAccount(addr);
    remember('browser');
  }, [ensureChain, adoptAccount]);

  const disconnect = useCallback(() => {
    setWallet(null);
    setAddress(null);
    setKind(null);
    remember(null);
  }, []);

  // after a refresh, reconnect the wallet used last time without a popup
  useEffect(() => {
    const last = remembered();
    if (last === 'local' && cfg.local) connectLocal();
    else if (last === 'browser' && window.ethereum) {
      window.ethereum
        .request({ method: 'eth_accounts' })
        .then((a) => {
          const [addr] = a as Address[];
          if (addr) adoptAccount(addr);
          else remember(null);
        })
        .catch(() => undefined);
    }
  }, [cfg.local, connectLocal, adoptAccount]);

  // follow account changes made in the wallet itself
  useEffect(() => {
    const eth = window.ethereum;
    if (kind !== 'browser' || !eth?.on) return;
    const onAccounts = (a: unknown) => {
      const [addr] = a as Address[];
      if (addr) adoptAccount(addr);
      else disconnect();
    };
    eth.on('accountsChanged', onAccounts);
    return () => eth.removeListener?.('accountsChanged', onAccounts);
  }, [kind, adoptAccount, disconnect]);

  const write = useCallback<WalletState['write']>(
    async (a) => {
      if (!wallet || !wallet.account) throw new Error('Connect a wallet first');
      if (kind === 'browser') await ensureChain();
      const hash = await wallet.writeContract({ ...a, account: wallet.account, chain } as Parameters<WalletClient['writeContract']>[0]);
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== 'success') throw new Error('Transaction reverted');
      return hash;
    },
    [wallet, pub, chain, kind, ensureChain],
  );

  const send = useCallback<WalletState['send']>(
    async (tx) => {
      if (!wallet || !wallet.account) throw new Error('Connect a wallet first');
      if (tx.chainId !== undefined && tx.chainId !== chain.id) {
        if (tx.chainId !== sepolia.id || kind !== 'browser' || !window.ethereum) throw new Error('Unsupported transaction network');
        const transport = custom(window.ethereum);
        await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(sepolia.id) }] });
        try {
          const client = createWalletClient({ account: wallet.account, chain: sepolia, transport });
          const hash = await client.sendTransaction({ to: tx.to, data: tx.data });
          const receipt = await createPublicClient({ chain: sepolia, transport }).waitForTransactionReceipt({ hash });
          if (receipt.status !== 'success') throw new Error('ENS record update reverted');
          return hash;
        } finally {
          await ensureChain().catch(() => undefined);
        }
      }
      if (kind === 'browser') await ensureChain();
      const hash = await wallet.sendTransaction({ account: wallet.account, chain, to: tx.to, data: tx.data } as Parameters<WalletClient['sendTransaction']>[0]);
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== 'success') throw new Error('Transaction reverted');
      return hash;
    },
    [wallet, pub, chain, kind, ensureChain],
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

const PLAIN: Record<string, string> = {
  InsufficientMargin: 'Not enough margin for this size. Deposit more or trade smaller.',
  NegativeCollateral: 'Your account balance is below zero. Deposit first.',
  QuoteExpired: 'The price expired. Get a new price.',
  NonceUsed: 'That price was already used. Get a new price.',
  PriceOutOfBand: 'The price moved too far from revenue. Get a new price.',
  OpenInterestCap: 'This market is full right now. Try a smaller size.',
  InsiderMustBeShort: "The agent's owner can only go short on their own agent.",
  StaleIndex: 'Revenue has not been reported recently, so trading is paused. Try again shortly.',
  NotListed: 'This agent has no market yet.',
  FullCloseRequired: 'Take profit and stop loss close the whole position.',
  TriggerNotHit: 'The take profit or stop loss price has not been reached.',
  ERC20InsufficientBalance: 'Not enough USDC in your wallet.',
  ERC20InsufficientAllowance: 'USDC spending was not approved. Try again.',
};
const SELECTORS: Record<string, string> = {
  '0x23bc1f9e': 'InsufficientMargin',
  '0x323636f5': 'NegativeCollateral',
  '0x8727a7f9': 'QuoteExpired',
  '0x1f6d5aef': 'NonceUsed',
  '0xa5f44447': 'PriceOutOfBand',
  '0xbea65360': 'OpenInterestCap',
  '0x91eab212': 'InsiderMustBeShort',
  '0xed4f37df': 'StaleIndex',
  '0x665c1c57': 'NotListed',
  '0x3cb4e2f8': 'FullCloseRequired',
  '0xc9c9c9b6': 'TriggerNotHit',
  '0xe450d38c': 'ERC20InsufficientBalance',
  '0xfb8f41b2': 'ERC20InsufficientAllowance',
};

/** Turns contract revert data into a sentence a person can act on. */
export function errText(e: unknown): string {
  const m = (e as { shortMessage?: string; message?: string })?.shortMessage ?? (e as Error)?.message ?? String(e);
  if (/user rejected|denied transaction/i.test(m)) return 'You cancelled in your wallet.';
  const sel = m.match(/custom error (0x[0-9a-f]{8})/i)?.[1]?.toLowerCase();
  const named = sel ? SELECTORS[sel] : m.match(/Error: (\w+)\(|reverted with the following reason:\s*(\w+)/)?.slice(1).find(Boolean);
  if (named && PLAIN[named]) return PLAIN[named];
  return m.split('\n')[0];
}
