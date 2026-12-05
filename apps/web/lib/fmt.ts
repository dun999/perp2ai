export const usd = (raw: string | bigint | number, digits = 0) => {
  const v = typeof raw === 'number' ? raw : Number(raw) / 1e6;
  return v.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
};

export const usdCompact = (raw: string | bigint | number) => {
  const v = typeof raw === 'number' ? raw : Number(raw) / 1e6;
  return v.toLocaleString('en-US', { style: 'currency', currency: 'USD', notation: v >= 10_000 ? 'compact' : 'standard', maximumFractionDigits: v >= 10_000 ? 1 : 0 });
};

export const pct = (f: number, digits = 2, signed = true) => `${signed && f > 0 ? '+' : ''}${(f * 100).toFixed(digits)}%`;

export const units = (wad: string | bigint, digits = 3) => (Number(wad) / 1e18).toFixed(digits);

export const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

export const ago = (t: number, now: number) => {
  const s = Math.max(0, now - t);
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
};
