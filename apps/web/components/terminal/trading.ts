'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Address, Hex } from 'viem';

/** The website trades through the same /api/v1 endpoints agents use. Amounts are base-unit strings. */

export interface Tx {
  to: Address;
  data: Hex;
  value: string;
  chainId: number;
}

export interface Position {
  market: string;
  side: 'long' | 'short' | 'flat';
  size: string; // WAD, signed
  notional: string; // USDC base units
  entry: string;
  mark: string;
  index: string;
  unrealizedPnl: string;
  initialMargin: string;
  maintenanceMargin: string;
  estimatedLiquidationPrice: string | null;
  leverageWad: string | null;
  liquidatable: boolean;
  fundingAccrued: string; // signed: negative = paid
  trigger: { takeProfit: string; stopLoss: string };
}

/** One balance backs every market (cross margin), like Binance or Hyperliquid. */
export interface Account {
  address: string;
  walletUsdc: string;
  allowance: string;
  collateral: string;
  equity: string;
  initialMargin: string;
  maintenanceMargin: string;
  available: string;
  withdrawable: string;
  markets: Position[];
}

export interface Funding {
  market: string;
  rateWad: string;
  whoPays: string;
  nextFundingTime: string;
  history: { hour: string; premium: string; rateWad: string }[];
}

export interface QuoteResult {
  quote: { maker: Address; price: string; size: string; expiry: string };
  quotes: unknown[];
  transaction: Tx;
}

export async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(plain(j.error ?? r.statusText));
  return j as T;
}

/** Server messages are written for agents; say the common ones in plain words. */
function plain(e: string) {
  if (/no maker supplied/i.test(e)) {
    if (/open interest cap/i.test(e)) return 'This size is over the open interest limit of this market right now. Try a smaller size.';
    if (/fetch failed|ENOTFOUND|ECONNREFUSED|timed? ?out|abort/i.test(e)) return 'The market makers cannot be reached right now. Try again in a minute.';
    return 'No market maker can fill this order right now.';
  }
  if (/no open position/i.test(e)) return 'You have no open position here.';
  if (/takeProfit must/i.test(e)) return 'Take profit must be above the mark price for a long, below it for a short.';
  if (/stopLoss must/i.test(e)) return 'Stop loss must be below the mark price for a long, above it for a short.';
  return e;
}

/** Your account across every market, refreshed every few seconds while a wallet is connected. */
export function useAccount(address: string | null) {
  const [acct, setAcct] = useState<Account | null>(null);
  const load = useCallback(async () => {
    if (!address) return setAcct(null);
    try {
      const r = await fetch(`/api/v1/accounts/${address}`, { cache: 'no-store' });
      if (r.ok) setAcct(await r.json());
    } catch {
      /* keep the last good value */
    }
  }, [address]);
  useEffect(() => {
    load();
    if (!address) return;
    const id = setInterval(load, 4000);
    return () => clearInterval(id);
  }, [load, address]);
  return { acct, reload: load };
}

/** "$1,052.00" style dollars typed by a person, to USDC base units. */
export function toBase(dollars: string): bigint {
  const [i, f = ''] = dollars.replace(/[^\d.]/g, '').split('.');
  return BigInt(i || '0') * 1_000_000n + BigInt((f + '000000').slice(0, 6));
}

export const fromBase = (raw: string | bigint) => Number(raw) / 1e6;
