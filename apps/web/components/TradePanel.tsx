'use client';

import { useCallback, useEffect, useState } from 'react';
import { maxUint256, parseUnits, type Abi } from 'viem';
import { mockUsdcAbi, perpMarketAbi } from '@perp2ai/core';
import { errText, useWallet } from './Wallet';
import { pct, units, usd } from '@/lib/fmt';
import type { AccountDTO, MarketDTO, QuoteDTO } from '@/lib/types';

const toWad = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;

/** `bare` drops the panel's own heading when the host already labels it (the terminal ticket). */
export function TradePanel({ market, demo, bare = false }: { market: MarketDTO; demo: boolean; bare?: boolean }) {
  const w = useWallet();
  const title = bare ? null : <h2>Trade</h2>;
  const [acct, setAcct] = useState<AccountDTO | null>(null);
  const [side, setSide] = useState<'long' | 'short'>('long');
  const [size, setSize] = useState(0.05);
  const [deposit, setDeposit] = useState('1000');
  const [withdraw, setWithdraw] = useState('');
  const [quotes, setQuotes] = useState<QuoteDTO[]>([]);
  const [failures, setFailures] = useState<{ maker: string; error: string }[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = useCallback(async () => {
    if (!w.address) return;
    const r = await fetch(`/api/account?market=${market.id}&address=${w.address}`, { cache: 'no-store' });
    if (r.ok) setAcct(await r.json());
  }, [w.address, market.id]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 3000);
    return () => clearInterval(id);
  }, [refresh]);

  const run = async (label: string, fn: () => Promise<string | void>) => {
    setBusy(label);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ ok: true, text });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  if (demo || !w.cfg.perp || !w.cfg.usdc) {
    return (
      <>
        {title}
        <p className="muted">Trading opens when the market is live. Run pnpm dev to start the local chain, the agents and the market makers.</p>
      </>
    );
  }
  const perp = w.cfg.perp;
  const usdcAddr = w.cfg.usdc;

  if (!w.address) {
    return (
      <>
        {title}
        <p className="muted">Go long if you think this agent will earn more than the mark says, short if less.</p>
        {w.cfg.local && (
          <button className="btn block" onClick={w.connectLocal}>
            Use local test wallet
          </button>
        )}
        <button className="btn quiet block" onClick={() => run('connect', w.connectBrowser)}>
          Connect browser wallet
        </button>
        {msg && <p className={`msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
      </>
    );
  }

  const index = Number(market.index) / 1e6;
  const pos = acct ? Number(acct.size) / 1e18 : 0;
  const equity = acct ? Number(acct.equity) / 1e6 : 0;
  const maxUnits = Math.max(0.01, Math.min(1, (Math.max(equity, 0) * market.maxLeverage * 0.95) / Math.max(index, 1)));
  const signed = side === 'long' ? size : -size;
  const best = quotes[0];

  const getQuotes = (sz: number) =>
    run('quotes', async () => {
      setQuotes([]);
      setFailures([]);
      const r = await fetch('/api/quotes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ market: market.name, size: toWad(sz).toString(), taker: w.address }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? 'quote request failed');
      const qs = (body.quotes as QuoteDTO[]).sort((a, b) => {
        const d = BigInt(a.quote.price) - BigInt(b.quote.price);
        return (sz > 0 ? 1 : -1) * (d > 0n ? 1 : d < 0n ? -1 : 0);
      });
      setQuotes(qs);
      setFailures(body.failures ?? []);
      if (!qs.length) throw new Error('No maker quoted this size');
    });

  const trade = (q: QuoteDTO) =>
    run('trade', async () => {
      const quote = { ...q.quote, size: BigInt(q.quote.size), price: BigInt(q.quote.price), expiry: BigInt(q.quote.expiry), nonce: BigInt(q.quote.nonce) };
      const hash = await w.write({ address: perp, abi: perpMarketAbi as Abi, functionName: 'trade', args: [quote, q.signature] });
      setQuotes([]);
      return `Filled ${units(q.quote.size.replace('-', ''))} at ${usd(q.quote.price)} from ${q.maker.name}. ${hash.slice(0, 10)}…`;
    });

  const doDeposit = () =>
    run('deposit', async () => {
      const amount = parseUnits(deposit || '0', 6);
      if (amount <= 0n) throw new Error('Enter an amount');
      if (!acct || BigInt(acct.allowance) < amount) {
        await w.write({ address: usdcAddr, abi: mockUsdcAbi as Abi, functionName: 'approve', args: [perp, maxUint256] });
      }
      await w.write({ address: perp, abi: perpMarketAbi as Abi, functionName: 'deposit', args: [market.id, amount] });
      return `Deposited ${usd(amount)} margin`;
    });

  const doWithdraw = () =>
    run('withdraw', async () => {
      const amount = parseUnits(withdraw || '0', 6);
      if (amount <= 0n) throw new Error('Enter an amount');
      await w.write({ address: perp, abi: perpMarketAbi as Abi, functionName: 'withdraw', args: [market.id, amount] });
      setWithdraw('');
      return `Withdrew ${usd(amount)}`;
    });

  const faucet = () =>
    run('faucet', async () => {
      const r = await fetch('/api/faucet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: w.address }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      return j.message ?? 'Sent test USDC';
    });

  const pnl = acct ? Number(BigInt(acct.equity) - BigInt(acct.collateral)) / 1e6 : 0;

  return (
    <>
      <div className="panel-head">
        {title ?? <span className="note">Wallet</span>}
        <button className="btn quiet sm" onClick={w.disconnect} title={w.address}>
          {w.address.slice(0, 6)}…{w.address.slice(-4)}
        </button>
      </div>

      <dl className="kv">
        <div>
          <dt>Wallet</dt>
          <dd>{acct ? usd(acct.walletUsdc, 2) : '…'} USDC</dd>
        </div>
        <div>
          <dt>Margin in this market</dt>
          <dd>{acct ? usd(acct.collateral, 2) : '…'}</dd>
        </div>
      </dl>
      {w.cfg.faucet && acct && BigInt(acct.walletUsdc) < 100_000_000n && (
        <button className="btn quiet block" disabled={!!busy} onClick={faucet}>
          {busy === 'faucet' ? 'Sending…' : w.cfg.local ? 'Get 10,000 test USDC' : 'Get test USDC and gas'}
        </button>
      )}
      <div className="field">
        <label htmlFor="dep">Deposit margin, USDC</label>
        <div className="field-row">
          <input id="dep" className="input" inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value.replace(/[^\d.]/g, ''))} />
          <button className="btn quiet" disabled={!!busy} onClick={doDeposit}>
            {busy === 'deposit' ? '…' : 'Deposit'}
          </button>
        </div>
      </div>

      <div className="seg" role="group" aria-label="Side">
        <button className="long" aria-pressed={side === 'long'} onClick={() => (setSide('long'), setQuotes([]))}>
          Long
        </button>
        <button className="short" aria-pressed={side === 'short'} onClick={() => (setSide('short'), setQuotes([]))}>
          Short
        </button>
      </div>
      <div className="control">
        <div className="control-head">
          <label htmlFor="size">Size, weeks of revenue</label>
          <b>{size.toFixed(3)}</b>
        </div>
        <input
          id="size"
          className="range"
          type="range"
          min={0.005}
          max={maxUnits}
          step={0.005}
          value={Math.min(size, maxUnits)}
          onChange={(e) => (setSize(Number(e.target.value)), setQuotes([]))}
          style={{ ['--fill' as string]: `${(Math.min(size, maxUnits) / maxUnits) * 100}%` } as React.CSSProperties}
        />
        <p className="note">
          ≈ {usd(size * index)} notional at the index. One unit is one week of {market.name}&apos;s revenue; at most one unit is open per side.
        </p>
      </div>
      <button className="btn block" disabled={!!busy || size <= 0} onClick={() => getQuotes(signed)}>
        {busy === 'quotes' ? 'Buying quotes over x402…' : `Get quotes to ${side === 'long' ? 'buy' : 'sell'}`}
      </button>

      {quotes.length > 0 && (
        <div className="quotes">
          {quotes.map((q, i) => (
            <div key={q.quote.nonce} className={`quote${i === 0 ? ' best' : ''}`}>
              <b>
                {q.maker.name} {q.maker.verified && <span className="up" title="ENS address matches the quote signer">✓</span>}
              </b>
              <span className="px">{usd(q.quote.price)}</span>
              <small>
                quote fee {usd(q.fee, 3)} paid over x402 · {pct((Number(q.quote.price) - Number(market.index)) / Number(market.index), 2)} vs index
              </small>
            </div>
          ))}
          {best && (
            <button className="btn block" disabled={!!busy} onClick={() => trade(best)}>
              {busy === 'trade' ? 'Settling on chain…' : `${side === 'long' ? 'Buy' : 'Sell'} at ${usd(best.quote.price)}`}
            </button>
          )}
        </div>
      )}
      {failures.length > 0 && (
        <p className="note">
          {failures.map((f) => (
            <span key={f.maker}>
              {f.maker}: {f.error}
              <br />
            </span>
          ))}
        </p>
      )}
      {msg && <p className={`msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}

      {acct && acct.size !== '0' && (
        <>
          <h2>Your position</h2>
          <dl className="kv">
            <div>
              <dt>Size</dt>
              <dd className={pos > 0 ? 'up' : 'down'}>
                {pos > 0 ? 'Long' : 'Short'} {Math.abs(pos).toFixed(3)}
              </dd>
            </div>
            <div>
              <dt>Entry</dt>
              <dd>{usd(acct.entry)}</dd>
            </div>
            <div>
              <dt>Unrealised PnL</dt>
              <dd className={pnl >= 0 ? 'up' : 'down'}>{usd(pnl, 2)}</dd>
            </div>
            <div>
              <dt>Equity / maintenance</dt>
              <dd>
                {usd(acct.equity, 2)} / {usd(acct.maintenanceMargin, 2)}
              </dd>
            </div>
            <div>
              <dt>Health</dt>
              <dd className={acct.liquidatable ? 'down' : 'up'}>{acct.liquidatable ? 'Liquidatable' : 'Healthy'}</dd>
            </div>
          </dl>
          <button
            className="btn quiet block"
            disabled={!!busy}
            onClick={() => {
              const close = -pos;
              setSide(close > 0 ? 'long' : 'short');
              setSize(Math.abs(close));
              getQuotes(Math.round(close * 1e6) / 1e6);
            }}
          >
            Get quotes to close
          </button>
        </>
      )}

      <div className="field">
        <label htmlFor="wd">Withdraw margin, USDC</label>
        <div className="field-row">
          <input id="wd" className="input" inputMode="decimal" placeholder="0" value={withdraw} onChange={(e) => setWithdraw(e.target.value.replace(/[^\d.]/g, ''))} />
          <button className="btn quiet" disabled={!!busy} onClick={doWithdraw}>
            {busy === 'withdraw' ? '…' : 'Withdraw'}
          </button>
        </div>
      </div>
      <p className="note">Quotes come from market-maker agents found through ENS. Perp2AI&apos;s quote agent pays their x402 fee; you sign and settle on chain.</p>
    </>
  );
}
