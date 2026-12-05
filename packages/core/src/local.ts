import { bytesToHex, type Hex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';

/**
 * Deterministic roles for the local stack, derived from anvil's public test mnemonic.
 * These keys are public; never use them anywhere but a local chain.
 */
export const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk';

export const ROLES = {
  deployer: 0,
  owners: [1, 2, 3, 4],
  indexers: [10, 11, 12],
  makers: [13, 14],
  traders: [15, 16],
  liquidator: 17,
  relayer: 18,
  exchange: 19,
  agentWallets: [20, 21, 22, 23],
  hedger: 1,
  webQuoter: 30,
  /** submits signed agent-name registrations for agents with no gas */
  ensRelayer: 31,
  demoUser: 40,
  payersFrom: 100,
  payers: 40,
  sybilsFrom: 200,
  sybils: 6,
} as const;

export const localAccount = (index: number) => mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: index });

export function localKey(index: number): Hex {
  const pk = localAccount(index).getHdKey().privateKey;
  if (!pk) throw new Error('no key');
  return bytesToHex(pk);
}

export const HCS_LOCAL_URL = 'http://127.0.0.1:5600';
export const LOCAL_TOPIC = '0.0.7001';

/** The demo economy the local stack simulates. Revenue numbers are produced by real payments. */
export interface DemoAgent {
  name: string;
  service: string;
  port: number;
  /** USDC per request */
  price: number;
  /** requests per day at the start of the backfill and at its end */
  rate: [number, number];
  /** day-to-day noise, 0..1 */
  noise: number;
  ownerIndex: number;
  walletIndex: number;
  sponsored: boolean;
}

export const DEMO_AGENTS: DemoAgent[] = [
  { name: 'research.perp2ai.eth', service: 'Deep research reports', port: 4101, price: 12, rate: [7, 12], noise: 0.12, ownerIndex: 2, walletIndex: 20, sponsored: true },
  { name: 'codereview.perp2ai.eth', service: 'Pull request review', port: 4102, price: 4, rate: [26, 22], noise: 0.45, ownerIndex: 3, walletIndex: 21, sponsored: false },
  { name: 'summarizer.perp2ai.eth', service: 'Summaries of any text', port: 4103, price: 0.8, rate: [40, 95], noise: 0.18, ownerIndex: 1, walletIndex: 22, sponsored: true },
  { name: 'translator.perp2ai.eth', service: 'Translation, 40 languages', port: 4104, price: 0.3, rate: [120, 118], noise: 0.08, ownerIndex: 4, walletIndex: 23, sponsored: false },
];

export interface DemoMaker {
  name: string;
  port: number;
  spreadBps: number;
  index: number;
  /** x402 fee per quote, USDC */
  quoteFee: number;
}

export const DEMO_MAKERS: DemoMaker[] = [
  { name: 'tightspread.perp2ai.eth', port: 4201, spreadBps: 35, index: 13, quoteFee: 0.01 },
  { name: 'deepbook.perp2ai.eth', port: 4202, spreadBps: 60, index: 14, quoteFee: 0.005 },
];
