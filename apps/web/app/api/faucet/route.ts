import { createWalletClient, formatUnits, http, isAddress, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ROLES, chainFor, localKey, mockUsdcAbi, usdc } from '@perp2ai/core';
import { hederaPayer } from '@perp2ai/core/node';
import { ApiError, handle, rateLimit } from '@/lib/api';
import { CHAIN_ID, IS_LOCAL, RPC_URL, deployment, pub } from '@/lib/server';

export const dynamic = 'force-dynamic';

const drips = new Map<string, number>();
let day = { start: 0, count: 0 };

/**
 * Test money for trying the markets. Local stack: mints test USDC and sets gas. Testnet: sends test
 * USDC (and a little HBAR for gas) from FAUCET_KEY, once a day per address, with a daily cap.
 */
export async function POST(req: Request) {
  return handle(async () => {
    const { address } = (await req.json().catch(() => ({}))) as { address?: string };
    const d = deployment();
    if (!d) throw new ApiError(503, 'no market deployment on this server');
    if (!address || !isAddress(address)) throw new ApiError(400, 'address required');

    if (IS_LOCAL) {
      const p = pub();
      await p.request({ method: 'anvil_setBalance' as never, params: [address, `0x${parseEther('10').toString(16)}`] as never });
      const wallet = createWalletClient({ account: privateKeyToAccount(localKey(ROLES.deployer)), chain: chainFor(CHAIN_ID, RPC_URL), transport: http(RPC_URL) });
      const hash = await wallet.writeContract({ address: d.usdc, abi: mockUsdcAbi, functionName: 'mint', args: [address, usdc(10_000)] });
      await p.waitForTransactionReceipt({ hash });
      return { ok: true, amount: usdc(10_000).toString(), hbar: 0, tx: hash, message: 'Added 10,000 test USDC to your wallet' };
    }

    const key = process.env.FAUCET_KEY;
    if (!key) throw new ApiError(404, 'no faucet on this server');
    const now = Date.now();
    const last = drips.get(address.toLowerCase()) ?? 0;
    if (now - last < 86_400_000) throw new ApiError(429, 'this address already got test USDC today');
    if (now - day.start > 86_400_000) day = { start: now, count: 0 };
    if (day.count >= Number(process.env.FAUCET_DAILY_CAP ?? 60)) throw new ApiError(429, 'the faucet is empty for today');
    rateLimit(req, 'faucet', 3, 86_400);
    drips.set(address.toLowerCase(), now);
    day.count++;

    const amount = usdc(Number(process.env.FAUCET_USD ?? 1000));
    const hbar = Number(process.env.FAUCET_HBAR ?? 1);
    const faucet = hederaPayer({ network: CHAIN_ID === 295 ? 'mainnet' : 'testnet', key, mirror: process.env.HEDERA_MIRROR_URL ?? 'https://testnet.mirrornode.hedera.com' });
    try {
      // HBAR first: a new address becomes a Hedera account (and can hold tokens) on its first transfer
      if (hbar > 0) await faucet.hbar(address, hbar);
      const tx = await faucet.pay(address, d.usdc, amount);
      return { ok: true, amount: amount.toString(), hbar, tx, message: `Sent ${Number(formatUnits(amount, 6)).toLocaleString('en-US')} test USDC${hbar ? ` and ${hbar} HBAR for gas` : ''}` };
    } catch (e) {
      drips.delete(address.toLowerCase());
      day.count--;
      throw new ApiError(502, `faucet transfer failed: ${(e as Error).message.split('\n')[0]}`);
    }
  });
}
