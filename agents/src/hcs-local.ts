/**
 * Local Hedera Consensus Service emulator. Serves the mirror node's topic-message REST shape so
 * the indexers and relayer run unchanged against real HCS on testnet.
 */
import { serve, json } from './lib/http';

interface Msg {
  topic_id: string;
  sequence_number: number;
  consensus_timestamp: string;
  message: string;
}

const topics = new Map<string, Msg[]>();
const port = Number(process.env.HCS_PORT ?? 5600);

serve(port, async (req) => {
  const url = new URL(req.url);
  const m = url.pathname.match(/^\/api\/v1\/topics\/([\d.]+)\/messages$/);
  if (!m) return json({ error: 'not found' }, 404);
  const topic = m[1];
  const list = topics.get(topic) ?? [];

  if (req.method === 'POST') {
    const { message } = (await req.json()) as { message: string };
    const now = Date.now();
    const msg: Msg = {
      topic_id: topic,
      sequence_number: list.length + 1,
      consensus_timestamp: `${Math.floor(now / 1000)}.${String((now % 1000) * 1_000_000).padStart(9, '0')}`,
      message: Buffer.from(message).toString('base64'),
    };
    list.push(msg);
    topics.set(topic, list);
    return json(msg);
  }

  // sequencenumber=gt:N or gte:N, as on the mirror node
  const [op, n] = (url.searchParams.get('sequencenumber') ?? 'gte:1').split(':');
  const from = Number(n ?? 1) + (op === 'gt' ? 1 : 0);
  const limit = Math.min(Number(url.searchParams.get('limit') ?? 100), 100);
  return json({ messages: list.filter((x) => x.sequence_number >= from).slice(0, limit), links: { next: null } });
});

console.log(`HCS emulator on http://127.0.0.1:${port}`);
