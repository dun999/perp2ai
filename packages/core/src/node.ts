export { deploymentsDir, loadDeployment, loadEnsDeployment } from './deploy';
import { AccountId, Client, PrivateKey, TopicMessageSubmitTransaction } from '@hashgraph/sdk';
import type { Publisher } from './consensus';

/** Publishes to a real Hedera Consensus Service topic. */
export class HederaHcsPublisher implements Publisher {
  private client: Client;
  constructor(opts: { network: 'testnet' | 'mainnet'; operatorId: string; operatorKey: string }) {
    this.client = opts.network === 'mainnet' ? Client.forMainnet() : Client.forTestnet();
    this.client.setOperator(AccountId.fromString(opts.operatorId), PrivateKey.fromStringECDSA(opts.operatorKey));
  }
  async publish(topicId: string, message: string) {
    const tx = await new TopicMessageSubmitTransaction({ topicId, message }).execute(this.client);
    const receipt = await tx.getReceipt(this.client);
    return receipt.topicSequenceNumber ? Number(receipt.topicSequenceNumber.toString()) : undefined;
  }
}
