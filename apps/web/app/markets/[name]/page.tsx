import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Terminal } from '@/components/terminal/Terminal';
import { getDetail, getMarkets } from '@/lib/server';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  return { title: decodeURIComponent((await params).name) };
}

export default async function MarketPage({ params }: { params: Promise<{ name: string }> }) {
  const name = decodeURIComponent((await params).name);
  const [data, detail] = await Promise.all([getMarkets(), getDetail(name)]);
  if (!detail) notFound();
  return <Terminal initial={data} initialDetail={detail} />;
}
