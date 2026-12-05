/**
 * Hedera Consensus Service. Indexers publish signed reports to a topic; anyone reads the topic
 * through the mirror node and relays a quorum to the oracle contract. The local stack runs an
 * emulator that serves the same mirror-node REST shape.
 */
export interface TopicMessage {
  sequence: number;
  consensusTimestamp: string;
  message: string;
}

export interface Publisher {
  publish(topicId: string, message: string): Promise<number | undefined>;
}

const fromB64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

export async function readTopic(mirrorBase: string, topicId: string, afterSeq: number, limit = 100): Promise<TopicMessage[]> {
  // sequence numbers start at 1, and the mirror node rejects gt:0
  const url = `${mirrorBase}/api/v1/topics/${topicId}/messages?sequencenumber=gte:${Math.max(1, afterSeq + 1)}&limit=${limit}&order=asc`;
  const r = await fetch(url);
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`topic read ${r.status}`);
  const body = (await r.json()) as { messages: { sequence_number: number; consensus_timestamp: string; message: string }[] };
  return body.messages.map((m) => ({ sequence: m.sequence_number, consensusTimestamp: m.consensus_timestamp, message: fromB64(m.message) }));
}

/** Publishes to the local HCS emulator. */
export class LocalHcsPublisher implements Publisher {
  constructor(private base: string) {}
  async publish(topicId: string, message: string) {
    const r = await fetch(`${this.base}/api/v1/topics/${topicId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    if (!r.ok) throw new Error(`hcs publish ${r.status}`);
    return ((await r.json()) as { sequence_number: number }).sequence_number;
  }
}
