import { concat, keccak256, toHex, type Hex } from 'viem';

/**
 * Deterministic role keys for a testnet deployment: keccak256(seed ‖ role). One secret seeds every
 * account, so the whole set can be rebuilt, and a process given a sub-seed (deriveKey(seed, 'payers'))
 * can derive its own keys without holding the master. Testnet only.
 */
export const deriveKey = (seed: Hex, role: string): Hex => keccak256(concat([seed, toHex(`perp2ai/v1/${role}`)]));
