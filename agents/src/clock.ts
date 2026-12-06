/**
 * Local only: fast-forwards the chain one hour every tick so a demo shows days of revenue,
 * hourly funding and payment expiries in minutes.
 */
import { createTestClient, http } from 'viem';
import { localChain, publicClientFor } from '@perp2ai/core';
import { MODE, argInt, chainNow, every } from './lib/ctx';

if (MODE !== 'local') throw new Error('clock is for the local stack only');

const tickMs = argInt('SIM_TICK_MS', 6000);
const test = createTestClient({ mode: 'anvil', chain: localChain, transport: http() });
const pub = publicClientFor(31337);

console.log(`clock: 1 simulated hour every ${tickMs / 1000}s`);
await every(tickMs, async () => {
  await test.increaseTime({ seconds: 3600 });
  await test.mine({ blocks: 1 });
  const t = await chainNow(pub);
  console.log('hour', new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 16));
});
