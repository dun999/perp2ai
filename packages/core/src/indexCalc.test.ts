import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cappedSum, computeIndex, volatilityBps, type Payment, type PayerProfile } from './indexCalc';
import { DAY, usdc } from './units';

test('cappedSum: ten equal payers keep the full total', () => {
  const r = cappedSum(Array(10).fill(usdc(100)), 0.1);
  assert.equal(r.total, usdc(1000));
});

test('cappedSum: no payer exceeds 10% of the index', () => {
  const amounts = [usdc(5000), ...Array(12).fill(usdc(100))];
  const r = cappedSum(amounts, 0.1);
  assert.ok(r.cap * 10n <= r.total + 10n);
  assert.ok(r.total < usdc(5000 + 1200));
  assert.ok(r.total >= usdc(1200));
});

test('cappedSum: fewer than ten payers cannot make an index', () => {
  assert.equal(cappedSum([usdc(10), usdc(20), usdc(30)], 0.1).total, 0n);
});

test('computeIndex drops owner-funded payers and payers without history', () => {
  const now = 100 * DAY;
  const agent = '0xagent';
  const owner = '0xowner';
  const payments: Payment[] = [];
  const profiles = new Map<string, PayerProfile>();
  for (let i = 0; i < 12; i++) {
    const from = `0xpayer${i}`;
    payments.push({ from, to: agent, amount: usdc(50), timestamp: now - DAY, id: `p${i}` });
    profiles.set(from, { firstSeen: now - 40 * DAY, fundedBy: new Set(['0xexchange']), counterparties: new Set([agent, '0xother']) });
  }
  payments.push({ from: '0xsybil', to: agent, amount: usdc(10_000), timestamp: now - DAY, id: 's' });
  profiles.set('0xsybil', { firstSeen: now - 40 * DAY, fundedBy: new Set([owner]), counterparties: new Set([agent, '0xother']) });
  payments.push({ from: '0xnewbie', to: agent, amount: usdc(500), timestamp: now - DAY, id: 'n' });
  profiles.set('0xnewbie', { firstSeen: now - 2 * DAY, fundedBy: new Set(['0xexchange']), counterparties: new Set([agent, '0xother']) });
  payments.push({ from: '0xpayer0', to: agent, amount: usdc(999), timestamp: now - 9 * DAY, id: 'old' });

  const r = computeIndex({ agent, owner, payments, profiles, now });
  assert.deepEqual(r.dropped.ownerFunded, ['0xsybil']);
  assert.deepEqual(r.dropped.noHistory, ['0xnewbie']);
  assert.equal(r.payers, 12);
  assert.equal(r.revenue, usdc(600));
});

test('volatility: steady revenue has low volatility', () => {
  assert.ok(volatilityBps([100, 101, 99, 100, 100, 102, 98]) < 100);
  assert.ok(volatilityBps([10, 300, 5, 200, 0, 150, 40]) > 2000);
});
