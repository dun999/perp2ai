import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Terminal } from '@/components/terminal/Terminal';
import { agentProfile } from '@/lib/agents';
import { getDetail, getInitialMarkets } from '@/lib/server';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  return { title: decodeURIComponent((await params).name) };
}

export default async function MarketPage({ params }: { params: Promise<{ name: string }> }) {
  const name = decodeURIComponent((await params).name);
  const [data, detail] = await Promise.all([getInitialMarkets(), getDetail(name).catch(() => undefined)]);
  if (detail) return <Terminal initial={data} initialDetail={detail} />;
  // the chain did not answer: render the shell and let the terminal's polling catch up
  if (!data || detail === undefined) return <Terminal initial={data} initialDetail={null} initialName={name} />;
  // a registered agent without a market: the terminal shows its income and listing checks
  if (!data.demo && (await agentProfile(name).catch(() => null))) return <Terminal initial={data} initialDetail={null} initialName={name} />;
  notFound();
}
