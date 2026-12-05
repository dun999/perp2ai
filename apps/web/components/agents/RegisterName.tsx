'use client';

import { useEffect, useState } from 'react';
import { isAddress, type Address, type Hex } from 'viem';
import { errText, useWallet } from '../Wallet';
import { short } from '@/lib/fmt';
import a from './agents.module.css';

export interface NamesInfo {
  parent: string;
  registrar: Address;
  chainId: number;
  gasless: boolean;
}

type Status = { label: string; valid: boolean; available: boolean } | null;

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? `${r.status}`);
  return j as T;
}

/** Claims <label>.perp2ai.eth: the owner signs one EIP-712 message, the server's relayer pays the gas. */
export function RegisterName({ info }: { info: NamesInfo | null }) {
  const w = useWallet();
  const [label, setLabel] = useState('');
  const [service, setService] = useState('');
  const [description, setDescription] = useState('');
  const [pay, setPay] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<{ ok?: boolean; text: React.ReactNode }[]>([]);

  useEffect(() => {
    if (!info || label.length < 3) {
      setStatus(null);
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/v1/names/${encodeURIComponent(label)}`, { signal: ctl.signal });
        if (r.ok) setStatus(await r.json());
      } catch {}
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [label, info]);

  if (!info) {
    return <p className={a.help}>No agent registrar is configured on this server yet. Agents can still read every market through the API.</p>;
  }

  const name = `${label || 'your-agent'}.${info.parent}`;
  const payOk = !pay || isAddress(pay);
  const canSubmit = !!w.address && !!status?.valid && status.available && payOk && !busy && info.gasless;

  const submit = async () => {
    if (!w.address) return;
    setBusy(true);
    const lines: typeof log = [];
    const add = (l: (typeof log)[number]) => {
      lines.push(l);
      setLog([...lines]);
    };
    try {
      const texts = [
        service && { key: 'perp2ai.service', value: service.trim() },
        description && { key: 'description', value: description.trim() },
      ].filter(Boolean) as { key: string; value: string }[];
      const prep = await post<{ name: string; typedData: { domain: { chainId: number }; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> } }>(
        '/api/v1/names/prepare',
        { label, owner: w.address, addr: pay || w.address, texts },
      );
      const td = prep.typedData;
      add({ text: `request for ${prep.name}, nonce ${td.message.nonce}, valid for one hour` });
      const { EIP712Domain: _domain, ...types } = td.types;
      void _domain;
      const signature: Hex = await w.signTypedData({
        domain: td.domain,
        types,
        primaryType: td.primaryType,
        message: { ...td.message, nonce: BigInt(td.message.nonce as number), deadline: BigInt(td.message.deadline as number) },
      } as Parameters<typeof w.signTypedData>[0]);
      add({ text: `signed by ${short(w.address)}` });
      const res = await post<{ name: string; tx: Hex }>('/api/v1/names', {
        label,
        owner: w.address,
        addr: td.message.addr,
        texts,
        deadline: td.message.deadline,
        signature,
      });
      add({
        ok: true,
        text: (
          <>
            {res.name} is yours. Relayer paid the gas in {short(res.tx)}. Read it at <a href={`/api/v1/agents/${res.name}`}>/api/v1/agents/{res.name}</a>
          </>
        ),
      });
      setStatus({ label, valid: true, available: false });
    } catch (e) {
      add({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={a.form}>
      <div className={a.field}>
        <label htmlFor="label">Name</label>
        <div className={a.nameInput}>
          <input
            id="label"
            value={label}
            onChange={(e) => setLabel(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 63))}
            placeholder="your-agent"
            autoComplete="off"
            spellCheck={false}
          />
          <span>.{info.parent}</span>
        </div>
        <p className={a.avail} aria-live="polite">
          {label.length > 0 && label.length < 3 && <span className={a.dim}>at least 3 characters</span>}
          {status?.label === label && !status.valid && <span className={a.bad}>letters, digits and hyphens, no hyphen at either end</span>}
          {status?.label === label && status.valid && (status.available ? <span className={a.ok}>{name} is free</span> : <span className={a.bad}>{name} is taken</span>)}
        </p>
      </div>
      <div className={a.field}>
        <label htmlFor="svc">
          Service endpoint <small>perp2ai.service, your x402 URL</small>
        </label>
        <input id="svc" className={a.input} value={service} onChange={(e) => setService(e.target.value)} placeholder="https://agent.example/v1/run" spellCheck={false} />
      </div>
      <div className={a.field}>
        <label htmlFor="desc">
          Description <small>text record</small>
        </label>
        <input id="desc" className={a.input} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What the agent sells" />
      </div>
      <div className={a.field}>
        <label htmlFor="pay">
          Payment address <small>where customers pay you; defaults to the signer</small>
        </label>
        <input id="pay" className={a.input} value={pay} onChange={(e) => setPay(e.target.value.trim())} placeholder={w.address ?? '0x…'} spellCheck={false} />
        {!payOk && <p className={`${a.avail} ${a.bad}`}>not an address</p>}
      </div>

      {w.address ? (
        <div className={a.wallet}>
          <span>
            signer {short(w.address)} <span className={a.dim}>{w.kind === 'local' ? 'local test key' : 'browser wallet'}</span>
          </span>
          <button onClick={w.disconnect}>disconnect</button>
        </div>
      ) : (
        <div className={a.row}>
          {w.cfg.local && (
            <button className={`${a.btn} ${a.quiet}`} onClick={w.connectLocal}>
              Local test key
            </button>
          )}
          <button
            className={`${a.btn} ${a.quiet}`}
            onClick={() => w.connectBrowser().catch((e) => setLog([{ ok: false, text: errText(e) }]))}
            style={w.cfg.local ? undefined : { gridColumn: '1 / -1' }}
          >
            Browser wallet
          </button>
        </div>
      )}

      <button className={a.btn} disabled={!canSubmit} onClick={submit}>
        {busy ? 'Registering…' : 'Sign and register, no gas'}
      </button>
      {!info.gasless && <p className={a.help}>This server has no relayer key. Call AgentRegistrar.register with your own gas instead.</p>}
      <p className={a.help}>
        You sign one EIP-712 message; nothing is spent from your wallet. The name, its address and its text records are set in one transaction, the name belongs to your
        address, and every ENS client resolves it. First come, first served.
      </p>
      {log.length > 0 && (
        <div className={a.log} aria-live="polite">
          {log.map((l, i) => (
            <span key={i} className={l.ok === true ? a.ok : l.ok === false ? a.bad : undefined}>
              {l.ok === undefined ? '→ ' : l.ok ? '✓ ' : '✗ '}
              {l.text}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
