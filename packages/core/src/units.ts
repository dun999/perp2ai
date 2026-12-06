export const USDC_DECIMALS = 6;
export const USDC = 1_000_000n;
export const WAD = 10n ** 18n;
/** Largest token allowance Hedera accepts: native (HTS) token amounts are 64-bit. */
export const MAX_ALLOWANCE = 2n ** 63n - 1n;
export const HOUR = 3600;
export const DAY = 86_400;

/** Whole or fractional dollars to USDC base units. */
export const usdc = (dollars: number): bigint => BigInt(Math.round(dollars * 1e6));

/** USDC base units to a plain number of dollars. */
export const toDollars = (raw: bigint): number => Number(raw) / 1e6;

/** WAD units to a plain number. */
export const fromWad = (raw: bigint): number => Number(raw) / 1e18;

/** A plain number to WAD units. */
export const toWad = (n: number): bigint => BigInt(Math.round(n * 1e6)) * 10n ** 12n;

export function fmtUsd(raw: bigint | number, digits = 0): string {
  const v = typeof raw === 'bigint' ? toDollars(raw) : raw;
  return v.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function fmtCompactUsd(raw: bigint | number): string {
  const v = typeof raw === 'bigint' ? toDollars(raw) : raw;
  return v.toLocaleString('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
}

export function fmtPct(fraction: number, digits = 2, signed = true): string {
  const s = (fraction * 100).toFixed(digits) + '%';
  return signed && fraction > 0 ? '+' + s : s;
}

export function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}
