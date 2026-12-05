import type { Metadata } from 'next';
import { Terminal } from '@/components/terminal/Terminal';
import { getDetail, getMarkets } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Markets' };

export default async function MarketsPage() {
  const data = await getMarkets();
  // open on the largest market by revenue
  const top = [...data.markets].sort((a, b) => Number(BigInt(b.index) - BigInt(a.index)))[0];
  const detail = top ? await getDetail(top.name).catch(() => null) : null;
  return <Terminal initial={data} initialDetail={detail} />;
}
