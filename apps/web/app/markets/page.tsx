import type { Metadata } from 'next';
import { Terminal } from '@/components/terminal/Terminal';
import { getDetail, getInitialMarkets } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Markets' };

export default async function MarketsPage() {
  const data = await getInitialMarkets();
  // open on the largest market by revenue
  const top = data?.markets[0];
  const detail = top ? await getDetail(top.name).catch(() => null) : null;
  return <Terminal initial={data} initialDetail={detail} />;
}
