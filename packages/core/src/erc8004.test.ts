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

// ------------------------------------------------------------- ENSv2 agent records (ENSIP-11/26/28/31)
import { createWalletClient, http, namehash } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  accountProofKey,
  accountsKey,
  decodeAccounts,
  dnsEncode,
  erc7930,
  evmCoinType,
  ownedAccountRecords,
  parsePaymentPreference,
  paymentPreference,
  verifyOwnedAccount,
} from './ensv2';
import { chooseRequirement, decodeX402, encodeX402, hederaTokenId, matchRequirement, requirements, type PaymentPayload } from './x402';

test('DNS wire format of an agent name', () => {
  assert.equal(dnsEncode('summarizer.perp2ai.eth'), '0x0a73756d6d6172697a657207706572703261690365746800');
});
test('ENSIP-11 coin types', () => {
  assert.equal(evmCoinType(296), 0x80000128n);
  assert.equal(evmCoinType(1), 60n);
});
test('ENSIP-31 payment preference round-trips Hedera testnet tokens', () => {
  const tusdc = '0x0000000000000000000000000000000000B354C4';
  const usdc = '0x0000000000000000000000000000000000068cDa';
  assert.ok(erc7930(296, tusdc).startsWith('0x0001000002012814'));
  const v = paymentPreference([{ chainId: 296, token: tusdc }, { chainId: 296, token: usdc }]);
  assert.deepEqual(parsePaymentPreference(v), [{ chainId: 296, token: tusdc }, { chainId: 296, token: usdc }]);
  assert.equal(parsePaymentPreference('0x0002'), null);
});

const signer = (k: `0x${string}`) => createWalletClient({ account: privateKeyToAccount(k), transport: http('http://127.0.0.1:1') });
test('ENSIP-28 accounts: consent verifies for the signer only, and expires', async () => {
  const name = 'summarizer.perp2ai.eth';
  const a = signer('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
  const now = Math.floor(Date.now() / 1000);
  const recs = await ownedAccountRecords({ name, ensChainId: 11155111, accountChainId: 296, signers: [a as never], expiresAt: BigInt(now + 86400) });
  assert.equal(recs[0].key, accountsKey(296));
  assert.deepEqual(decodeAccounts(recs[0].value), [a.account.address]);
  const proof = recs.find((r) => r.key === accountProofKey(296, a.account.address))!.value;
  assert.equal((await verifyOwnedAccount({ name, ensChainId: 11155111, accountChainId: 296, account: a.account.address, proof })).verified, true);
  const other = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a').address;
  assert.equal((await verifyOwnedAccount({ name, ensChainId: 11155111, accountChainId: 296, account: other, proof })).verified, false);
  assert.equal((await verifyOwnedAccount({ name: 'other.perp2ai.eth', ensChainId: 11155111, accountChainId: 296, account: a.account.address, proof })).verified, false);
  assert.equal((await verifyOwnedAccount({ name, ensChainId: 11155111, accountChainId: 296, account: a.account.address, proof, now: now + 2 * 86400 })).verified, false);
  assert.notEqual(namehash(name), '0x');
});

// ----------------------------------------------------------------------------------------- x402 v2
test('x402 v2: header encoding and requirement matching', () => {
  const req = requirements({ price: 800_000n, payTo: '0.0.1234', asset: '0.0.11752644', network: 'hedera:testnet', extra: { feePayer: '0.0.7162784' } });
  assert.deepEqual(decodeX402(encodeX402(req)), req);
  const alt = { ...req, asset: '0.0.429274' };
  const p = (accepted: typeof req): PaymentPayload => ({ x402Version: 2, accepted, payload: { transaction: 'AA==' } });
  assert.equal(matchRequirement([req, alt], p(alt)), alt);
  assert.equal(matchRequirement([req], p({ ...req, amount: '1' })), undefined);
  assert.equal(matchRequirement([req], p({ ...req, extra: { feePayer: '0.0.1' } })), undefined);
  assert.equal(hederaTokenId('0x0000000000000000000000000000000000b354c4'), '0.0.11752644');
  // the payer's preferred asset wins, and nothing above the cap is chosen
  const payer = { address: '0x0', networks: ['hedera:testnet'], sign: async () => ({ transaction: '' }) } as never;
  assert.equal(chooseRequirement([req, alt], payer, { maxAmount: 1_000_000n, assets: ['0.0.429274'] }), alt);
  assert.equal(chooseRequirement([req], payer, { maxAmount: 1n }), undefined);
});
