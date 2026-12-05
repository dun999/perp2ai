'use client';

import { useEffect, useState } from 'react';
import type { Abi } from 'viem';
import { perpMarketAbi } from '@perp2ai/core';
import { errText, useWallet } from './Wallet';

interface Result {
  name: string;
  id: `0x${string}`;
  addr: string | null;
  owner: string | null;
  listed: boolean;
  sponsored: boolean;
  attestedOwner: string;
  eligible: boolean;
  checks: { label: string; ok: boolean; detail: string }[];
}

export function ListChecker() {
  const w = useWallet();
  const [name, setName] = useState('');
  const [res, setRes] = useState<Result | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const check = async (e?: React.FormEvent, which = name) => {
    e?.preventDefault();
    setMsg(null);
    setRes(null);
    setBusy(true);
    try {
      const r = await fetch(`/api/eligibility?name=${encodeURIComponent(which.trim())}`, { cache: 'no-store' });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error);
      setRes(body);
    } catch (err) {
      setMsg({ ok: false, text: errText(err) });
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: 'listMarket' | 'setSponsored') => {
    if (!res || !w.cfg.perp) return;
    setBusy(true);
    setMsg(null);
    try {
      const args = fn === 'listMarket' ? [res.name] : [res.id, true];
      await w.write({ address: w.cfg.perp, abi: perpMarketAbi as Abi, functionName: fn, args });
      setMsg({ ok: true, text: fn === 'listMarket' ? `${res.name} is listed.` : `${res.name} is now a sponsored listing.` });
      await check();
    } catch (err) {
      setMsg({ ok: false, text: errText(err) });
    } finally {
      setBusy(false);
    }
  };

  // /list?name=research.perp2ai.eth, linked from the markets terminal: check it straight away
  useEffect(() => {
    const n = new URLSearchParams(window.location.search).get('name');
    if (!n) return;
    setName(n);
    check(undefined, n);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isOwner = !!res && !!w.address && res.attestedOwner.toLowerCase() === w.address.toLowerCase();

  return (
    <div style={{ display: 'grid', gap: 24, maxWidth: 760 }}>
      <form onSubmit={check} style={{ display: 'grid', gap: 16 }}>
        <label htmlFor="ens" className="muted">
          Agent ENS name
        </label>
        <input id="ens" className="big-input" placeholder="summarizer.eth" autoComplete="off" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="ctas">
          <button className="btn" disabled={busy || !name.trim()}>
            {busy && !res ? 'Checking…' : 'Check eligibility'}
          </button>
        </div>
      </form>

      {res && (
        <div>
          <div className="check-list">
            {res.checks.map((c) => (
              <div className="check" key={c.label}>
                <i className={c.ok ? 'ok' : ''}>{c.ok ? '✓' : '·'}</i>
                <b style={{ fontWeight: 500 }}>{c.label}</b>
                <span>{c.detail}</span>
              </div>
            ))}
          </div>
          {res.listed ? (
            <div className="ctas">
              <a className="btn" href={`/markets/${res.name}`}>
                Open the {res.name} market
              </a>
              {!res.sponsored && isOwner && (
                <button className="btn quiet" disabled={busy} onClick={() => act('setSponsored')}>
                  Sponsor this listing
                </button>
              )}
            </div>
          ) : !w.address ? (
            <div className="ctas">
              {w.cfg.local && (
                <button className="btn" onClick={w.connectLocal}>
                  Use local test wallet to list
                </button>
              )}
              <button className="btn quiet" onClick={() => w.connectBrowser().catch((e) => setMsg({ ok: false, text: errText(e) }))}>
                Connect browser wallet
              </button>
            </div>
          ) : (
            <button className="btn" disabled={busy || !res.eligible} onClick={() => act('listMarket')}>
              {res.eligible ? `List ${res.name}` : 'Not eligible yet'}
            </button>
          )}
        </div>
      )}
      {msg && <p className={`msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
    </div>
  );
}
