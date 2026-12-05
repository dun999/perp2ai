/**
 * ENS text records Perp2AI reads and writes. The agent's payment address is its ENS `addr` record.
 */
export const RECORDS = {
  /** x402 endpoint where an underlying agent sells its service */
  service: 'perp2ai.service',
  /** x402 endpoint where a market maker sells signed quotes */
  quote: 'perp2ai.quote',
  /** written by Perp2AI on sponsored listings: latest index, USDC */
  index: 'perp2ai.index',
  /** written by Perp2AI on sponsored listings: latest mark, USDC */
  mark: 'perp2ai.mark',
  /** the agent's disclosed hedge on its own revenue */
  hedge: 'perp2ai.hedge',
} as const;

export type RecordKey = (typeof RECORDS)[keyof typeof RECORDS];
