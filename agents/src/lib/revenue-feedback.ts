import { keccak256, stringToHex, type Address } from 'viem';
import { DAY, reputationAbi, type ReportMessage } from '@perp2ai/core';
import type { Ctx } from './ctx';

/** Rebuild this indexer's daily deduplication set from confirmed registry events after a restart. */
export class RevenueFeedback {
  private day = -1;
  private posted = new Set<bigint>();
  constructor(private c: Ctx, private registry: Address, private base: string) {}

  async publish(msg: ReportMessage, sequence: number, endpoint: string) {
    const { pub, wallet } = this.c;
    const head = await pub.getBlock();
    const day = Math.floor(Number(head.timestamp) / DAY);
    const contract = { address: this.registry, abi: reputationAbi } as const;
    if (day !== this.day) {
      let low = BigInt(this.c.dep.startBlock), high = head.number;
      while (low < high) {
        const mid = (low + high) / 2n;
        if ((await pub.getBlock({ blockNumber: mid })).timestamp < BigInt(day * DAY)) low = mid + 1n;
        else high = mid;
      }
      const posted = new Set<bigint>();
      for (let fromBlock = low; fromBlock <= head.number; fromBlock += 9000n) {
        const end = fromBlock + 8999n;
        const events = await pub.getContractEvents({ ...contract, eventName: 'NewFeedback', strict: true,
          args: { clientAddress: wallet.account.address, indexedTag1: 'revenue7d' }, fromBlock, toBlock: end < head.number ? end : head.number });
        for (const e of events) if (e.args.tag2 === 'perp2ai') posted.add(e.args.agentId);
      }
      this.posted = posted;
      this.day = day;
    }
    const id = BigInt(msg.report.agentId);
    if (!id || this.posted.has(id)) return;
    const uri = `${this.base}/api/v1/agents/${msg.name}/reports/${sequence}`;
    const hash = keccak256(stringToHex(JSON.stringify(msg, null, 2)));
    const tx = await wallet.writeContract({ ...contract, functionName: 'giveFeedback',
      args: [id, BigInt(msg.report.revenue), 6, 'revenue7d', 'perp2ai', endpoint, uri, hash] });
    if ((await pub.waitForTransactionReceipt({ hash: tx })).status !== 'success') throw new Error('feedback reverted');
    this.posted.add(id);
  }
}
