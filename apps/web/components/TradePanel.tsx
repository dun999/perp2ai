'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { errText, useWallet } from './Wallet';
import { usd } from '@/lib/fmt';
import type { MarketDTO } from '@/lib/types';
import { fromBase, post, toBase, type Account, type QuoteResult, type Tx } from './terminal/trading';
import s from './terminal/term.module.css';

const PCTS = [10, 25, 50, 100];
/** Seconds a price is offered before asking again; makers sign quotes for longer than this. */
const PRICE_LIFE = 60;

async function requestFaucet(address: string) {
  const r = await fetch('/api/faucet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return (j.message as string | undefined) ?? 'Sent test USDC to your wallet.';
}

/** For an agent that is not trading yet: connect, see your balance and get test USDC, so you are ready when it opens. */
export function WalletBox({ acct, reload }: { acct: Account | null; reload: () => void }) {
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ ok: true, text });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };
  const wallet = acct ? fromBase(acct.walletUsdc) : null;
  return (
    <div className={s.walletBox}>
      {!w.address ? (
        <>
          <p className={s.obHint}>Connect now and get test USDC, so you can trade as soon as it opens.</p>
          <button className="btn block" disabled={busy} onClick={() => run(w.connectBrowser)}>
            Connect wallet
          </button>
          {w.cfg.local && (
            <button className="btn quiet block" onClick={w.connectLocal}>
              Use local test wallet
            </button>
          )}
        </>
      ) : (
        <>
          <div className={s.obRow}>
            <span>Your wallet</span>
            <span className={s.num}>{wallet === null ? '…' : `${usd(wallet, 2)} USDC`}</span>
          </div>
          {w.cfg.faucet && (wallet ?? 0) < 100 ? (
            <button className="btn block" disabled={busy} onClick={() => run(() => requestFaucet(w.address!))}>
              {busy ? 'Sending…' : 'Get test USDC'}
            </button>
          ) : (
            <p className={s.obHint}>You are ready. Trading starts here when the market opens.</p>
          )}
        </>
      )}
      {msg && <p className={`msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
    </div>
  );
}

const amt = (n: number) => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Deposit or withdraw margin for one market, in a floating card. Balances come from the wallet and the market. */
function TransferCard({ market, acct, pos, start, onClose, onDone }: {
  market: string;
  acct: Account;
  pos: Account['markets'][number] | null;
  start: 'deposit' | 'withdraw';
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const w = useWallet();
  const [mode, setMode] = useState(start);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  // the page behind stays still while the card is open
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  const margin = BigInt(pos?.margin ?? '0');
  const open = !!pos && BigInt(pos.size) !== 0n;
  // with a position open, the margin above what the position needs can leave (2% kept for price moves)
  const free = open ? ((BigInt(pos!.equity) - BigInt(pos!.initialMargin)) * 98n) / 100n : margin;
  const maxBase = mode === 'deposit' ? BigInt(acct.walletUsdc) : free < 0n ? 0n : free < margin ? free : margin;
  const max = Number(maxBase) / 1e6;
  const n = toBase(amount);
  const tooMuch = n > maxBase;

  const notional = pos ? fromBase(pos.notional) : 0;
  const equity = pos ? fromBase(pos.equity) : 0;
  const equityAfter = equity + (mode === 'deposit' ? 1 : -1) * (Number(n) / 1e6);
  const lev = (e: number) => (e > 0 ? `${(notional / e).toFixed(2)}×` : '–');

  const faucet = async () => {
    setBusy('faucet');
    setErr(null);
    try {
      onDone(await requestFaucet(acct.address));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const submit = async () => {
    setBusy('send');
    setErr(null);
    try {
      if (mode === 'deposit') {
        const r = await post<{ transactions: Tx[] }>('/tx/deposit', { market, amount: n.toString(), from: w.address });
        for (const tx of r.transactions) await w.send(tx);
      } else {
        const r = await post<{ transaction: Tx }>('/tx/withdraw', { market, amount: n.toString() });
        await w.send(r.transaction);
      }
      onDone(`${mode === 'deposit' ? 'Deposited' : 'Withdrew'} ${amt(Number(n) / 1e6)}.`);
      onClose();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const tab = (m: 'deposit' | 'withdraw', label: string) => (
    <button role="tab" aria-selected={mode === m} disabled={!!busy} onClick={() => (setMode(m), setAmount(''), setErr(null))}>
      {label}
    </button>
  );

  return createPortal(
    <div className={`${s.theme} ${s.tBack}`} onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className={s.tCard} role="dialog" aria-modal="true" aria-label={mode === 'deposit' ? 'Deposit' : 'Withdraw'}>
        <div className={s.tHead}>
          <div className={s.tTabs} role="tablist">
            {tab('deposit', 'Deposit')}
            {tab('withdraw', 'Withdraw')}
          </div>
          <button className={s.tClose} aria-label="Close" disabled={!!busy} onClick={onClose}>
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className={s.tRows}>
          <div><span>Margin</span><span>{amt(Number(margin) / 1e6)}</span></div>
          <div><span>{mode === 'deposit' ? 'Deposit from' : 'Withdraw to'}</span><span>{short(acct.address)}</span></div>
          <div>
            <span>{mode === 'deposit' ? 'Available to deposit' : 'Available to withdraw'}</span>
            <span>{amt(max)}</span>
          </div>
        </div>

        <div className={s.tAmountHead}>
          <span>{mode === 'deposit' ? 'Deposit amount' : 'Withdraw amount'}</span>
          <button disabled={!!busy || maxBase <= 0n} onClick={() => setAmount((Number(maxBase) / 1e6).toString())}>
            Max {max.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </button>
        </div>
        <label className={`${s.tInput} ${tooMuch ? s.tOver : ''}`}>
          <span className={s.tToken}>USDC</span>
          <input autoFocus inputMode="decimal" placeholder="0" value={amount} disabled={!!busy}
            onChange={(e) => (setAmount(e.target.value.replace(/[^\d.]/g, '')), setErr(null))}
            aria-label={mode === 'deposit' ? 'Deposit amount in USDC' : 'Withdraw amount in USDC'} />
        </label>

        {(open || (mode === 'deposit' && w.cfg.faucet && max < 100)) && (
          <div className={s.tRows}>
            {open && <div><span>Leverage</span><span>{lev(equity)} → {n > 0n && !tooMuch ? lev(equityAfter) : lev(equity)}</span></div>}
            {mode === 'deposit' && w.cfg.faucet && max < 100 && (
              <div>
                <span>Test USDC</span>
                <button className={s.tLink} disabled={!!busy} onClick={faucet}>{busy === 'faucet' ? 'Sending…' : 'Get test USDC'}</button>
              </div>
            )}
          </div>
        )}

        <button className={`btn block ${s.tGo}`} disabled={!!busy || n <= 0n || tooMuch} onClick={submit}>
          {busy === 'send' ? 'Confirm in wallet…' : tooMuch ? 'More than available' : mode === 'deposit' ? 'Deposit' : 'Withdraw'}
        </button>
        {err && <p className="msg err">{err}</p>}
      </div>
    </div>,
    document.body,
  );
}

/** The order box. A person trades through the same /api/v1 calls an agent makes, then signs in their wallet. */
export function TradePanel({ market, demo, acct, reload }: { market: MarketDTO; demo: boolean; acct: Account | null; reload: () => void }) {
  const w = useWallet();
  const [side, setSide] = useState<'long' | 'short'>('long');
  const [size, setSize] = useState('');
  const [withTpsl, setWithTpsl] = useState(false);
  const [tp, setTp] = useState('');
  const [sl, setSl] = useState('');
  const [transfer, setTransfer] = useState<'deposit' | 'withdraw' | null>(null);
  const [quote, setQuote] = useState<QuoteResult | null>(null);
  const [quoteAt, setQuoteAt] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  // a price is offered for a short while, then the person asks again
  useEffect(() => {
    if (quote && now - quoteAt >= PRICE_LIFE) setQuote(null);
  }, [quote, quoteAt, now]);

  const pos = acct?.markets.find((p) => p.market === market.name) ?? null;
  const margin = pos ? fromBase(pos.margin) : 0;
  const equity = pos ? fromBase(pos.equity) : 0;
  const wallet = acct ? fromBase(acct.walletUsdc) : 0;
  const held = pos ? fromBase(pos.notional) : 0;
  const maxSize = Math.max(0, equity * market.maxLeverage * 0.95 - held);
  const sizeUsd = Number(size) || 0;
  const leverageAfter = equity > 0 ? (held + sizeUsd) / equity : 0;

  const run = async (label: string, fn: () => Promise<string | void>) => {
    setBusy(label);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ ok: true, text });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  if (demo || !w.cfg.perp) {
    return <p className={s.note}>Trading is off on sample data.</p>;
  }

  if (!w.address) {
    return (
      <div className={s.ob}>
        <p className={s.obIntro}>Go long if you expect this agent to earn more than the mark price, short if you expect less.</p>
        <button className="btn block" onClick={() => run('connect', w.connectBrowser)}>
          Connect wallet
        </button>
        {w.cfg.local && (
          <button className="btn quiet block" onClick={w.connectLocal}>
            Use local test wallet
          </button>
        )}
        {msg && <p className={`msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
      </div>
    );
  }

  const getPrice = () =>
    run('quote', async () => {
      if (sizeUsd <= 0) throw new Error('Enter a size');
      if (margin <= 0) throw new Error('Deposit first');
      const q = await post<QuoteResult>('/orders/quote', { market: market.name, side, usd: toBase(size).toString(), taker: w.address });
      setQuoteAt(Math.floor(Date.now() / 1000));
      setQuote(q);
    });

  const confirm = (q: QuoteResult) =>
    run('trade', async () => {
      await w.send(q.transaction);
      setQuote(null);
      let done = `${side === 'long' ? 'Long' : 'Short'} ${usd(sizeUsd, 2)} filled at ${usd(q.quote.price, 2)}.`;
      if (withTpsl && (tp || sl)) {
        setBusy('tpsl');
        const r = await post<{ transaction: Tx }>('/tx/tpsl', { market: market.name, takeProfit: toBase(tp).toString(), stopLoss: toBase(sl).toString(), from: w.address });
        await w.send(r.transaction);
        done += ' Take profit / stop loss set.';
      }
      setSize('');
      return done;
    });

  const faucet = () => run('faucet', () => requestFaucet(w.address!));

  // one next action at a time: test USDC, then margin, then the order
  const needFunds = !!w.cfg.faucet && !!acct && wallet <= 0 && margin <= 0;
  // with no confirmed revenue the market has no room for new positions; with a full cap only closing works
  const paused = BigInt(market.index) === 0n;
  const full = market.oiUsed >= 0.999;
  const left = quote ? PRICE_LIFE - (now - quoteAt) : 0;

  return (
    <div className={s.ob}>
      <div className="seg" role="group" aria-label="Side">
        <button className="long" aria-pressed={side === 'long'} onClick={() => (setSide('long'), setQuote(null))}>
          Long
        </button>
        <button className="short" aria-pressed={side === 'short'} onClick={() => (setSide('short'), setQuote(null))}>
          Short
        </button>
      </div>

      <div className={s.obMargin}>
        <div className={s.obRow}>
          <span className={s.tip} data-tip="USDC that backs your position in this market. You can lose up to this amount.">
            Margin
          </span>
          <b>{acct ? usd(margin, 2) : '…'}</b>
        </div>
        <div className={s.obRow}>
          <span>Wallet</span>
          <span className={s.num}>{acct ? `${usd(wallet, 2)} USDC` : '…'}</span>
        </div>
        {needFunds ? (
          <>
            <p className={s.obHint}>Step 1: get free test USDC to trade with.</p>
            <button className="btn block" disabled={!!busy} onClick={faucet}>
              {busy === 'faucet' ? 'Sending…' : 'Get test USDC'}
            </button>
          </>
        ) : (
          <>
            {acct && margin <= 0 && <p className={s.obHint}>Step 2: deposit some USDC as margin. It stays yours and you can withdraw it any time.</p>}
            <button className={`btn block sm ${s.onGrey}`} disabled={!acct || !!busy} onClick={() => setTransfer('deposit')}>
              Deposit / Withdraw
            </button>
          </>
        )}
      </div>

      <label className={s.obLabel} htmlFor="size">
        Size
      </label>
      <div className={s.obInput}>
        <input id="size" inputMode="decimal" placeholder="0" value={size} onChange={(e) => (setSize(e.target.value.replace(/[^\d.]/g, '')), setQuote(null))} />
        <span>USD</span>
      </div>
      <div className={s.chips}>
        {PCTS.map((p) => (
          <button key={p} disabled={maxSize <= 0} onClick={() => (setSize(((maxSize * p) / 100).toFixed(2)), setQuote(null))}>
            {p === 100 ? 'Max' : `${p}%`}
          </button>
        ))}
      </div>

      <label className={s.check}>
        <input type="checkbox" checked={withTpsl} onChange={(e) => setWithTpsl(e.target.checked)} />
        Take profit / stop loss
      </label>
      {withTpsl && (
        <div className={s.obPair}>
          <div className={s.obInput}>
            <input inputMode="decimal" placeholder="Take profit" value={tp} onChange={(e) => setTp(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Take profit price" />
            <span>$</span>
          </div>
          <div className={s.obInput}>
            <input inputMode="decimal" placeholder="Stop loss" value={sl} onChange={(e) => setSl(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Stop loss price" />
            <span>$</span>
          </div>
        </div>
      )}

      <div className={s.sum}>
        <div className={s.obRow}>
          <span className={s.tip} data-tip="Your position value divided by your margin, after this order.">
            Leverage
          </span>
          <span className={leverageAfter > market.maxLeverage ? s.down : s.num}>
            {leverageAfter ? `${leverageAfter.toFixed(2)}×` : '–'} <small className={s.muted}>max {market.maxLeverage.toFixed(1)}×</small>
          </span>
        </div>
        <div className={s.obRow}>
          <span>Mark price</span>
          <span className={s.num}>{usd(market.mark, 2)}</span>
        </div>
      </div>

      {quote ? (
        <div className={s.fill}>
          <div className={s.obRow}>
            <span>Your price</span>
            <b>{usd(quote.quote.price, 2)}</b>
          </div>
          <p className={s.note}>
            Best of {quote.quotes.length} market maker{quote.quotes.length === 1 ? '' : 's'}. Valid for {Math.max(0, left)}s.
          </p>
          <button className={`btn block ${side === 'long' ? s.goLong : s.goShort}`} disabled={!!busy} onClick={() => confirm(quote)}>
            {busy === 'trade' ? 'Confirm in wallet…' : busy === 'tpsl' ? 'Setting take profit / stop loss…' : `${side === 'long' ? 'Long' : 'Short'} ${usd(sizeUsd, 2)} at ${usd(quote.quote.price, 2)}`}
          </button>
        </div>
      ) : (
        <>
          {(paused || full) && (
            <p className={s.obHint}>
              {paused
                ? 'Paused: fewer than 10 customers paid this agent in the last 24 hours, so no new positions can open. You can still close yours.'
                : 'This market is full. New positions open when others close.'}
            </p>
          )}
          {acct && margin <= 0 && !needFunds && !paused && !full ? (
            <button className="btn block" onClick={() => setTransfer('deposit')}>
              Deposit
            </button>
          ) : (
            <button className="btn block" disabled={!!busy || sizeUsd <= 0 || margin <= 0 || paused || full} onClick={getPrice}>
              {busy === 'quote' ? 'Asking market makers…' : paused ? 'Paused' : full ? 'Market full' : margin <= 0 ? 'Deposit first' : `Get price to go ${side}`}
            </button>
          )}
        </>
      )}
      {msg && <p className={`msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
      {transfer && acct && (
        <TransferCard market={market.name} acct={acct} pos={pos} start={transfer} onClose={() => setTransfer(null)}
          onDone={(text) => (setMsg({ ok: true, text }), reload())} />
      )}

      <div className={s.obFoot}>
        <span>Prices come from market-maker agents. You sign every step in your wallet.</span>
        <button onClick={w.disconnect} title={w.address}>
          {w.address.slice(0, 6)}…{w.address.slice(-4)} · Disconnect
        </button>
      </div>
    </div>
  );
}
