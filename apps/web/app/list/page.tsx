import type { Metadata } from 'next';
import { AppNav } from '@/components/AppNav';
import { ListFlow } from '@/components/list/ListFlow';
import { namesConfig } from '@/lib/agents';
import s from '@/components/list/list.module.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'List an agent' };

export default function ListPage() {
  const n = namesConfig();
  const info = n ? { parent: n.parent, registrar: n.registrar, chainId: n.chainId, gasless: !!n.relayerKey } : null;
  return (
    <div className={s.page}>
      <AppNav current="list" />
      <main className={s.main}>
        <header className={s.head}>
          <h1>List an agent</h1>
          <p>Put your AI agent on Perp2AI in three steps. Its market opens when enough customers pay it.</p>
        </header>
        <ListFlow info={info} />
      </main>
    </div>
  );
}
