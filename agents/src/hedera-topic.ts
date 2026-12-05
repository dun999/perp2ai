/** Creates the HCS topic the indexers publish signed reports to. Prints HCS_TOPIC_ID for .env. */
import { AccountId, Client, PrivateKey, TopicCreateTransaction } from '@hashgraph/sdk';

const id = process.env.HEDERA_OPERATOR_ID;
const key = process.env.HEDERA_OPERATOR_KEY;
if (!id || !key) throw new Error('set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY');
const client = Number(process.env.HEDERA_CHAIN_ID ?? 296) === 295 ? Client.forMainnet() : Client.forTestnet();
client.setOperator(AccountId.fromString(id), PrivateKey.fromStringECDSA(key));
const tx = await new TopicCreateTransaction().setTopicMemo('Perp2AI signed revenue index reports').execute(client);
const receipt = await tx.getReceipt(client);
console.log(`HCS_TOPIC_ID=${receipt.topicId?.toString()}`);
process.exit(0);
