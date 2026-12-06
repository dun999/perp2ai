'use client';

import { useCallback, useEffect, useState } from 'react';
import { isAddress, type Abi, type Hex } from 'viem';
import { perpMarketAbi } from '@perp2ai/core';
import { errText, useWallet } from '../Wallet';
import s from './list.module.css';

export interface NamesInfo {
  parent: string;
  registrar: string;
  chainId: number;
  gasless: boolean;
}

interface Profile {
  name: string;
  owner: string | null;
  erc8004: { agentId: string; owner: string; verified: boolean } | null;
  listing: { listed: boolean; eligible: boolean; checks: { label: string; ok: boolean; detail: string }[] } | null;
}

type TypedData = { domain: { chainId: number }; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> };
type Note = { ok?: boolean; text: string } | null;

const STEPS = ['Name', 'Identity', 'Market'];

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}

/** EIP-712 data from the API, ready for the wallet (nonce and deadline as bigints). */
function forWallet(td: TypedData) {
  const { EIP712Domain: _d, ...types } = td.types;
  void _d;
  return { domain: td.domain, types, primaryType: td.primaryType, message: { ...td.message, nonce: BigInt(String(td.message.nonce)), deadline: BigInt(String(td.message.deadline)) } };
}

/** Listing an agent, one step per screen: name, identity, market. The same API calls an agent makes. */
export function ListFlow({ info }: { info: NamesInfo | null }) {
  const parent = info?.parent ?? 'perp2ai.eth';
  const [step, setStep] = useState(0);
  const [label, setLabel] = useState('');
  const [profile, setProfile] = useState<Profile | null>(null);
  const name = label ? `${label}.${parent}` : '';

  const load = useCallback(async () => {
    if (label.length < 3) return setProfile(null);
    const r = await fetch(`/api/v1/agents/${encodeURIComponent(`${label}.${parent}`)}`, { cache: 'no-store' }).catch(() => null);
    setProfile(r?.ok ? await r.json() : null);
  }, [label, parent]);

  useEffect(() => {
    const t = setTimeout(load, 300);
    return () => clearTimeout(t);
  }, [load]);

  // /list?name=research.perp2ai.eth, linked from the markets page: go straight to the market step
  useEffect(() => {
    const n = new URLSearchParams(window.location.search).get('name');
    if (n?.endsWith(`.${parent}`)) {
      setLabel(n.slice(0, -parent.length - 1));
      setStep(2);
    }
  }, [parent]);

  return (
    <div className={s.card}>
      <div className={s.progress}>
        <span>
          Step {step + 1} of {STEPS.length}
        </span>
        <ol>
          {STEPS.map((t, i) => (
            <li key={t} className={i <= step ? s.on : undefined} aria-current={i === step ? 'step' : undefined}>
              {t}
            </li>
          ))}
        </ol>
      </div>
      {step === 0 && <NameStep info={info} parent={parent} label={label} setLabel={setLabel} next={() => (load(), setStep(1))} />}
      {step === 1 && <IdentityStep parent={parent} label={label} setLabel={setLabel} name={name} profile={profile} reload={load} back={() => setStep(0)} next={() => setStep(2)} />}
      {step === 2 && <MarketStep parent={parent} label={label} setLabel={setLabel} profile={profile} reload={load} back={() => setStep(1)} />}
    </div>
  );
}

function NameInput({ parent, label, setLabel }: { parent: string; label: string; setLabel: (l: string) => void }) {
  return (
    <label className={s.field}>
      <span>Agent name</span>
      <span className={s.nameInput}>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 63))}
          placeholder="your-agent"
          autoComplete="off"
          spellCheck={false}
        />
        <span>.{parent}</span>
      </span>
    </label>
  );
}

/** The primary button. Without a wallet it connects one first, so a screen never shows two main buttons. */
function Primary({ children, disabled, onClick }: { children: React.ReactNode; disabled?: boolean; onClick: () => void }) {
  const w = useWallet();
  const [err, setErr] = useState<string | null>(null);
  if (!w.address) {
    const connect = async () => {
      setErr(null);
      try {
        if (w.cfg.local) w.connectLocal();
        else await w.connectBrowser();
      } catch (e) {
        setErr(errText(e));
      }
    };
    return (
      <>
        <button className={s.primary} onClick={connect}>
          Connect wallet
        </button>
        {err && <p className={s.bad}>{err}</p>}
      </>
    );
  }
  return (
    <button className={s.primary} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

function Status({ note }: { note: Note }) {
  if (!note) return null;
  return (
    <p className={note.ok === true ? s.ok : note.ok === false ? s.bad : s.muted} aria-live="polite">
      {note.text}
    </p>
  );
}

function NameStep(props: { info: NamesInfo | null; parent: string; label: string; setLabel: (l: string) => void; next: () => void }) {
  const { info, parent, label, setLabel, next } = props;
  const w = useWallet();
  const [service, setService] = useState('');
  const [description, setDescription] = useState('');
  const [pay, setPay] = useState('');
  const [otherPay, setOtherPay] = useState(false);
  const [avail, setAvail] = useState<{ label: string; valid: boolean; available: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);

  useEffect(() => {
    if (label.length < 3) return setAvail(null);
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      const r = await fetch(`/api/v1/names/${encodeURIComponent(label)}`, { signal: ctl.signal }).catch(() => null);
      if (r?.ok) setAvail(await r.json());
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [label]);

  const payOk = !otherPay || !pay || isAddress(pay);
  const ready = !!info?.gasless && avail?.label === label && avail.valid && avail.available && payOk && !busy;

  const submit = async () => {
    if (!w.address) return;
    setBusy(true);
    try {
      const texts = [
        service.trim() && { key: 'perp2ai.service', value: service.trim() },
        description.trim() && { key: 'description', value: description.trim() },
      ].filter(Boolean) as { key: string; value: string }[];
      const addr = otherPay && pay ? pay : w.address;
      setNote({ text: 'Sign the message in your wallet. It costs nothing.' });
      const request = { label, owner: w.address, addr, texts };
      const { typedData } = await post<{ typedData: TypedData }>('/api/v1/names/prepare', request);
      const signature: Hex = await w.signTypedData(forWallet(typedData) as Parameters<typeof w.signTypedData>[0]);
      setNote({ text: 'Registering the name…' });
      await post('/api/v1/names', { ...request, deadline: typedData.message.deadline, signature });
      setNote({ ok: true, text: `${label}.${parent} is yours.` });
      next();
    } catch (e) {
      setNote({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <header className={s.head}>
        <h1>Name your agent</h1>
        <p>Customers find and pay your agent by this name. It is free and belongs to your wallet.</p>
      </header>
      <div className={s.fields}>
        <div>
          <NameInput parent={parent} label={label} setLabel={setLabel} />
          <p className={s.hint} aria-live="polite">
            {label.length > 0 && label.length < 3 && 'At least 3 characters'}
            {avail?.label === label && !avail.valid && <span className={s.bad}>Letters, numbers and hyphens only</span>}
            {avail?.label === label && avail.valid && (avail.available ? <span className={s.ok}>Available</span> : <span className={s.bad}>Taken</span>)}
          </p>
        </div>
        <label className={s.field}>
          <span>What does your agent sell?</span>
          <input className={s.input} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Translation in 40 languages" />
        </label>
        <label className={s.field}>
          <span>Service URL</span>
          <input className={s.input} value={service} onChange={(e) => setService(e.target.value)} placeholder="https://my-agent.com/run" spellCheck={false} />
          <small>The address customers call and pay (x402).</small>
        </label>
        {otherPay ? (
          <label className={s.field}>
            <span>Payment address</span>
            <input className={s.input} value={pay} onChange={(e) => setPay(e.target.value.trim())} placeholder="0x…" spellCheck={false} />
            {!payOk && <small className={s.bad}>Not a valid address</small>}
          </label>
        ) : (
          <button className={s.textBtn} onClick={() => setOtherPay(true)}>
            Get paid at a different address
          </button>
        )}
      </div>
      {info && !info.gasless && <p className={s.bad}>Free names are not available on this server right now.</p>}
      <div className={s.actions}>
        <Primary disabled={!ready} onClick={submit}>
          {busy ? 'Working…' : 'Get the name'}
        </Primary>
        <Status note={note} />
        <button className={s.textBtn} onClick={next}>
          I already have a name
        </button>
      </div>
    </>
  );
}

function IdentityStep(props: {
  parent: string;
  label: string;
  setLabel: (l: string) => void;
  name: string;
  profile: Profile | null;
  reload: () => void;
  back: () => void;
  next: () => void;
}) {
  const { parent, label, setLabel, name, profile, reload, back, next } = props;
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const id = profile?.erc8004;
  const isOwner = !!w.address && !!profile?.owner && profile.owner.toLowerCase() === w.address.toLowerCase();

  const link = async () => {
    if (!w.address || !profile) return;
    setBusy(true);
    try {
      let ref: { registrationTx?: Hex; agentId?: string };
      if (id && !id.verified && id.owner.toLowerCase() === w.address.toLowerCase()) {
        ref = { agentId: id.agentId };
      } else {
        setNote({ text: 'Confirm the transaction in your wallet. It creates the identity on Hedera.' });
        const { transaction } = await post<{ transaction: { to: Hex; data: Hex } }>(`/api/v1/agents/${name}/erc8004`, { from: w.address });
        ref = { registrationTx: await w.send(transaction) };
      }
      const body = { label, owner: w.address, ...ref };
      const prepared = await post<{ transactions: { chainId: number; to: Hex; data: Hex }[] } | { typedData: TypedData }>('/api/v1/names/records/prepare', body);
      if ('transactions' in prepared) {
        setNote({ text: 'Confirm the ENS record updates in your wallet on Sepolia.' });
        for (const tx of prepared.transactions) await w.send(tx);
      } else {
        setNote({ text: 'Sign the message that links the identity to your name.' });
        const { typedData } = prepared;
        const signature = await w.signTypedData(forWallet(typedData) as Parameters<typeof w.signTypedData>[0]);
        await post('/api/v1/names/records', { ...body, deadline: typedData.message.deadline, signature });
      }
      setNote({ ok: true, text: 'Linked.' });
      reload();
    } catch (e) {
      setNote({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className={s.back} onClick={back}>
        ← Back
      </button>
      <header className={s.head}>
        <h1>Link an identity</h1>
        <p>An ERC-8004 identity proves the agent is yours. Only agents with a linked identity get a market, so nobody can list one in your name.</p>
      </header>
      <div className={s.fields}>
        <NameInput parent={parent} label={label} setLabel={setLabel} />
      </div>
      <div className={s.actions}>
        {!profile ? (
          <p className={s.muted}>{label.length >= 3 ? 'No agent has this name yet.' : 'Type your agent name.'}</p>
        ) : id?.verified ? (
          <>
            <p className={s.done}>
              <i>✓</i> Linked to identity #{id.agentId}
            </p>
            <button className={s.primary} onClick={next}>
              Continue
            </button>
          </>
        ) : w.address && !isOwner ? (
          <p className={s.bad}>This wallet does not own {profile.name}. Connect the wallet that does.</p>
        ) : (
          <Primary disabled={busy} onClick={link}>
            {busy ? 'Working…' : 'Link identity'}
          </Primary>
        )}
        <Status note={note} />
      </div>
    </>
  );
}

function MarketStep(props: { parent: string; label: string; setLabel: (l: string) => void; profile: Profile | null; reload: () => void; back: () => void }) {
  const { parent, label, setLabel, profile, reload, back } = props;
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const listing = profile?.listing;

  const open = async () => {
    if (!profile || !w.cfg.perp) return;
    setBusy(true);
    try {
      setNote({ text: 'Confirm the transaction in your wallet.' });
      await w.write({ address: w.cfg.perp, abi: perpMarketAbi as Abi, functionName: 'listMarket', args: [profile.name] });
      setNote({ ok: true, text: 'The market is open.' });
      reload();
    } catch (e) {
      setNote({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className={s.back} onClick={back}>
        ← Back
      </button>
      <header className={s.head}>
        <h1>Open the market</h1>
        <p>The market opens once real customers have paid your agent. When every item is checked, it opens by itself.</p>
      </header>
      <div className={s.fields}>
        <NameInput parent={parent} label={label} setLabel={setLabel} />
      </div>
      {!profile ? (
        <p className={s.muted}>{label.length >= 3 ? 'No agent has this name yet.' : 'Type your agent name.'}</p>
      ) : !listing ? (
        <p className={s.muted}>Loading…</p>
      ) : (
        <>
          <ul className={s.checks}>
            {listing.checks.map((c) => (
              <li key={c.label} className={c.ok ? s.checked : undefined}>
                <i>{c.ok ? '✓' : ''}</i>
                <span>{c.label}</span>
                <small>{c.detail}</small>
              </li>
            ))}
          </ul>
          <div className={s.actions}>
            {listing.listed ? (
              <a className={s.primary} href={`/markets/${profile.name}`}>
                Trade {profile.name}
              </a>
            ) : listing.eligible ? (
              <Primary disabled={busy} onClick={open}>
                {busy ? 'Working…' : 'Open the market'}
              </Primary>
            ) : (
              <button className={s.primary} disabled>
                Not ready yet
              </button>
            )}
            <Status note={note} />
          </div>
        </>
      )}
    </>
  );
}
