'use client';

import { useEffect, useState } from 'react';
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

/** The order box. A person trades through the same /api/v1 calls an agent makes, then signs in their wallet. */
export function TradePanel({ market, demo, acct, reload }: { market: MarketDTO; demo: boolean; acct: Account | null; reload: () => void }) {
  const w = useWallet();
  const [side, setSide] = useState<'long' | 'short'>('long');
  const [size, setSize] = useState('');
  const [withTpsl, setWithTpsl] = useState(false);
  const [tp, setTp] = useState('');
  const [sl, setSl] = useState('');
  const [marginForm, setMarginForm] = useState<'add' | 'withdraw' | null>(null);
  const [amount, setAmount] = useState('');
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
  const sendAll = async (txs: Tx[]) => {
    for (const tx of txs) await w.send(tx);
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
      if (margin <= 0) throw new Error('Add margin first');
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

  const moveMargin = (mode: 'add' | 'withdraw') =>
    run('margin', async () => {
      const n = toBase(amount);
      if (n <= 0n) throw new Error('Enter an amount');
      if (mode === 'add' && acct && n > BigInt(acct.walletUsdc)) throw new Error(`Your wallet has ${usd(wallet, 2)} USDC. Get test USDC first, or add less.`);
      if (mode === 'withdraw' && n > BigInt(pos?.margin ?? '0')) throw new Error(`You can withdraw up to ${usd(margin, 2)}.`);
      if (mode === 'add') {
        const r = await post<{ transactions: Tx[] }>('/tx/deposit', { market: market.name, amount: n.toString(), from: w.address });
        await sendAll(r.transactions);
      } else {
        const r = await post<{ transaction: Tx }>('/tx/withdraw', { market: market.name, amount: n.toString() });
        await w.send(r.transaction);
      }
      setAmount('');
      setMarginForm(null);
      return `${mode === 'add' ? 'Added' : 'Withdrew'} ${usd(Number(n) / 1e6, 2)}.`;
    });

  const faucet = () => run('faucet', () => requestFaucet(w.address!));

  // one next action at a time: test USDC, then margin, then the order
  const needFunds = !!w.cfg.faucet && !!acct && wallet <= 0 && margin <= 0;
  // with no confirmed revenue the market has no room for new positions; with a full cap only closing works
  const paused = BigInt(market.index) === 0n;
  const full = market.oiUsed >= 0.999;
  const showMarginForm = needFunds ? null : (marginForm ?? (acct && margin <= 0 ? 'add' : null));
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
        ) : showMarginForm ? (
          <>
            {margin <= 0 && !marginForm && <p className={s.obHint}>Step 2: move some USDC in as margin. It stays yours and you can withdraw it any time.</p>}
            <div className={s.obInput}>
              <input inputMode="decimal" placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Margin amount in USDC" />
              <span>USDC</span>
            </div>
            <div className={marginForm ? s.obPair : undefined}>
              <button className="btn block" disabled={!!busy} onClick={() => moveMargin(showMarginForm)}>
                {busy === 'margin' ? 'Confirm in wallet…' : showMarginForm === 'add' ? 'Add margin' : 'Withdraw'}
              </button>
              {marginForm && (
                <button className={`btn ${s.onGrey}`} disabled={!!busy} onClick={() => setMarginForm(null)}>
                  Cancel
                </button>
              )}
            </div>
          </>
        ) : (
          <div className={s.obLinks}>
            <button onClick={() => setMarginForm('add')}>Add margin</button>
            <button onClick={() => setMarginForm('withdraw')}>Withdraw</button>
          </div>
        )}
        {w.cfg.faucet && acct && !needFunds && wallet < 100 && (
          <button className={`btn block sm ${s.onGrey}`} disabled={!!busy} onClick={faucet}>
            {busy === 'faucet' ? 'Sending…' : 'Get test USDC'}
          </button>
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
          <button className="btn block" disabled={!!busy || sizeUsd <= 0 || margin <= 0 || paused || full} onClick={getPrice}>
            {busy === 'quote' ? 'Asking market makers…' : paused ? 'Paused' : full ? 'Market full' : margin <= 0 ? 'Add margin first' : `Get price to go ${side}`}
          </button>
        </>
      )}
      {msg && <p className={`msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}

      <div className={s.obFoot}>
        <span>Prices come from market-maker agents. You sign every step in your wallet.</span>
        <button onClick={w.disconnect} title={w.address}>
          {w.address.slice(0, 6)}…{w.address.slice(-4)} · Disconnect
        </button>
      </div>
    </div>
  );
}
