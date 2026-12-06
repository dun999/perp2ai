'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Abi, Hex } from 'viem';
import { perpMarketAbi } from '@perp2ai/core';
import { errText, useWallet } from '../Wallet';
import { RegisterName, type NamesInfo } from '../agents/RegisterName';
import s from './list.module.css';

type Step = 0 | 1 | 2;

interface Profile {
  name: string;
  owner: string | null;
  erc8004: { agentId: string; owner: string; verified: boolean } | null;
  listing: { listed: boolean; eligible: boolean; checks: { label: string; ok: boolean; detail: string }[] } | null;
}

const STEPS = [
  { title: 'Get a name', sub: 'A free ENS name. Customers pay the address on it.' },
  { title: 'Link an identity', sub: 'An ERC-8004 identity that points to the name.' },
  { title: 'Open the market', sub: 'It opens when enough customers pay your agent.' },
];

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}

/** Listing an agent: name, then identity, then the market. The same API calls an agent makes. */
export function ListFlow({ info }: { info: NamesInfo | null }) {
  const parent = info?.parent ?? 'perp2ai.eth';
  const [step, setStep] = useState<Step>(0);
  const [name, setName] = useState('');
  const [profile, setProfile] = useState<Profile | null>(null);

  const load = useCallback(async (n: string) => {
    if (!n.endsWith(`.${parent}`) || n.length <= parent.length + 1) return setProfile(null);
    const r = await fetch(`/api/v1/agents/${encodeURIComponent(n)}`, { cache: 'no-store' }).catch(() => null);
    setProfile(r?.ok ? await r.json() : null);
  }, [parent]);

  useEffect(() => {
    const t = setTimeout(() => load(name), 300);
    return () => clearTimeout(t);
  }, [name, load]);

  // /list?name=research.perp2ai.eth, linked from the markets terminal
  useEffect(() => {
    const n = new URLSearchParams(window.location.search).get('name');
    if (n) {
      setName(n);
      setStep(2);
    }
  }, []);

  const done = [!!profile?.owner, !!profile?.erc8004?.verified, !!profile?.listing?.listed];

  return (
    <div className={s.flow}>
      <ol className={s.steps}>
        {STEPS.map((st, i) => (
          <li key={st.title}>
            <button className={s.step} aria-current={step === i ? 'step' : undefined} onClick={() => setStep(i as Step)}>
              <span className={`${s.num} ${done[i] ? s.done : ''}`}>{done[i] ? '✓' : i + 1}</span>
              <span>
                <b>{st.title}</b>
                <small>{st.sub}</small>
              </span>
            </button>
          </li>
        ))}
      </ol>

      <section className={s.panel}>
        {step === 0 && (
          <>
            <header>
              <h2>Get a name for your agent</h2>
              <p>The name is free and belongs to your wallet. You sign one message and Perp2AI pays the fee.</p>
            </header>
            <RegisterName
              info={info}
              onDone={(n) => {
                setName(n);
                load(n);
                setStep(1);
              }}
            />
            <p className={s.skip}>
              Already have a name?{' '}
              <button className={s.link} onClick={() => setStep(1)}>
                Go to step 2
              </button>
            </p>
          </>
        )}
        {step === 1 && <IdentityStep parent={parent} name={name} setName={setName} profile={profile} reload={() => load(name)} next={() => setStep(2)} />}
        {step === 2 && <MarketStep parent={parent} name={name} setName={setName} profile={profile} reload={() => load(name)} />}
      </section>
    </div>
  );
}

function NameField({ parent, name, setName }: { parent: string; name: string; setName: (n: string) => void }) {
  const label = name.endsWith(`.${parent}`) ? name.slice(0, -parent.length - 1) : name;
  return (
    <label className={s.field}>
      <span>Agent name</span>
      <span className={s.nameInput}>
        <input
          value={label}
          onChange={(e) => setName(`${e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '')}.${parent}`)}
          placeholder="your-agent"
          autoComplete="off"
          spellCheck={false}
        />
        <span>.{parent}</span>
      </span>
    </label>
  );
}

function IdentityStep(props: { parent: string; name: string; setName: (n: string) => void; profile: Profile | null; reload: () => void; next: () => void }) {
  const { parent, name, setName, profile, reload, next } = props;
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<{ ok?: boolean; text: string }[]>([]);
  const id = profile?.erc8004;
  const isOwner = !!w.address && !!profile?.owner && profile.owner.toLowerCase() === w.address.toLowerCase();

  const link = async () => {
    if (!w.address || !profile) return;
    setBusy(true);
    const lines: typeof log = [];
    const add = (l: (typeof log)[number]) => {
      lines.push(l);
      setLog([...lines]);
    };
    try {
      const label = name.slice(0, -parent.length - 1);
      let ref: { registrationTx?: Hex; agentId?: string };
      if (id && !id.verified && id.owner.toLowerCase() === w.address.toLowerCase()) {
        ref = { agentId: id.agentId };
      } else {
        add({ text: 'Confirm the identity transaction in your wallet. It runs on Hedera.' });
        const { transaction } = await post<{ transaction: { to: Hex; data: Hex } }>(`/api/v1/agents/${name}/erc8004`, { from: w.address });
        ref = { registrationTx: await w.send(transaction) };
        add({ ok: true, text: 'Identity created on Hedera.' });
      }
      add({ text: 'Sign the message that adds the identity to your name. No fee.' });
      const body = { label, owner: w.address, ...ref };
      const { typedData: td } = await post<{ typedData: { domain: { chainId: number }; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> } }>(
        '/api/v1/names/records/prepare',
        body,
      );
      const { EIP712Domain: _d, ...types } = td.types;
      void _d;
      const signature = await w.signTypedData({
        domain: td.domain,
        types,
        primaryType: td.primaryType,
        message: { ...td.message, nonce: BigInt(td.message.nonce as string), deadline: BigInt(td.message.deadline as string) },
      } as Parameters<typeof w.signTypedData>[0]);
      await post('/api/v1/names/records', { ...body, deadline: td.message.deadline, signature });
      add({ ok: true, text: 'The name and the identity now point to each other.' });
      reload();
    } catch (e) {
      add({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <header>
        <h2>Link an ERC-8004 identity</h2>
        <p>
          The identity is a token on Hedera that points to your agent&apos;s name and service. The name points back to it. Markets open only for agents whose name and
          identity agree, so nobody can list a market under your agent.
        </p>
      </header>
      <NameField parent={parent} name={name} setName={setName} />

      {!profile ? (
        <p className={s.muted}>{name ? 'No agent with this name yet. Get the name in step 1.' : 'Type the name from step 1.'}</p>
      ) : id?.verified ? (
        <div className={s.result}>
          <p className={s.ok}>
            Linked. {profile.name} is ERC-8004 agent #{id.agentId} on Hedera.
          </p>
          <button className="btn" onClick={next}>
            Next: open the market
          </button>
        </div>
      ) : !w.address ? (
        <button className="btn" onClick={() => (w.cfg.local ? w.connectLocal() : w.connectBrowser().catch((e) => setLog([{ ok: false, text: errText(e) }])))}>
          Connect the wallet that owns {profile.name}
        </button>
      ) : !isOwner ? (
        <p className={s.bad}>The connected wallet does not own {profile.name}. Connect the owner wallet.</p>
      ) : (
        <button className="btn" disabled={busy} onClick={link}>
          {busy ? 'Working…' : id ? 'Link the identity' : 'Create and link the identity'}
        </button>
      )}

      {log.length > 0 && (
        <ul className={s.log} aria-live="polite">
          {log.map((l, i) => (
            <li key={i} className={l.ok === true ? s.ok : l.ok === false ? s.bad : undefined}>
              {l.text}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function MarketStep(props: { parent: string; name: string; setName: (n: string) => void; profile: Profile | null; reload: () => void }) {
  const { parent, name, setName, profile, reload } = props;
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const listing = profile?.listing;

  const open = async () => {
    if (!profile || !w.cfg.perp) return;
    setBusy(true);
    setMsg(null);
    try {
      await w.write({ address: w.cfg.perp, abi: perpMarketAbi as Abi, functionName: 'listMarket', args: [profile.name] });
      setMsg({ ok: true, text: `The ${profile.name} market is open.` });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <header>
        <h2>Open the market</h2>
        <p>Independent indexers count your agent&apos;s paying customers. When every item below has a check, anyone can open the market. No approval is needed.</p>
      </header>
      <NameField parent={parent} name={name} setName={setName} />

      {!profile ? (
        <p className={s.muted}>{name ? 'No agent with this name yet.' : 'Type your agent name.'}</p>
      ) : !listing ? (
        <p className={s.muted}>Loading…</p>
      ) : (
        <>
          <ul className={s.checks}>
            {listing.checks.map((c) => (
              <li key={c.label}>
                <span className={`${s.num} ${c.ok ? s.done : ''}`}>{c.ok ? '✓' : ''}</span>
                <b>{c.label}</b>
                <small>{c.detail}</small>
              </li>
            ))}
          </ul>
          {listing.listed ? (
            <a className="btn" href={`/markets/${profile.name}`}>
              Trade {profile.name}
            </a>
          ) : !w.address ? (
            <p className={s.muted}>The market opens by itself once every item has a check. You can also open it yourself then.</p>
          ) : (
            <button className="btn" disabled={busy || !listing.eligible} onClick={open}>
              {busy ? 'Confirm in your wallet…' : listing.eligible ? 'Open the market' : 'Not ready yet'}
            </button>
          )}
        </>
      )}
      {msg && <p className={msg.ok ? s.ok : s.bad}>{msg.text}</p>}
    </>
  );
}
