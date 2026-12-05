import { createWalletClient, http, isAddress, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ROLES, chainFor, localKey, mockUsdcAbi, usdc } from '@perp2ai/core';
import { CHAIN_ID, IS_LOCAL, RPC_URL, deployment, pub } from '@/lib/server';

export const dynamic = 'force-dynamic';

/** Local stack only: test USDC and gas for whoever asks. */
export async function POST(req: Request) {
  const { address } = (await req.json().catch(() => ({}))) as { address?: string };
  const d = deployment();
  if (!IS_LOCAL || !d) return Response.json({ error: 'faucet is only on the local stack' }, { status: 404 });
  if (!address || !isAddress(address)) return Response.json({ error: 'address required' }, { status: 400 });
  const p = pub();
  await p.request({ method: 'anvil_setBalance' as never, params: [address, `0x${parseEther('10').toString(16)}`] as never });
  const wallet = createWalletClient({ account: privateKeyToAccount(localKey(ROLES.deployer)), chain: chainFor(CHAIN_ID, RPC_URL), transport: http(RPC_URL) });
  const hash = await wallet.writeContract({ address: d.usdc, abi: mockUsdcAbi, functionName: 'mint', args: [address, usdc(10_000)] });
  await p.waitForTransactionReceipt({ hash });
  return Response.json({ ok: true, minted: usdc(10_000).toString(), tx: hash });
}
