import test from 'node:test';
import assert from 'node:assert/strict';
import { ensIdentityKey, interoperableRegistry } from './erc8004';

test('ENSIP-25 mainnet worked example for agent 167', () => {
  assert.equal(ensIdentityKey(1, '0x8004a169fb4a3325136eb29fa0ceb6d2e539a432', 167n),
    'agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]');
});
test('ERC-7930 uses two minimal chain-reference bytes for Hedera testnet', () => {
  assert.equal(interoperableRegistry(296, '0x8004A818BFB912233c491871b3d84c89A494BD9e'),
    '0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e');
});
