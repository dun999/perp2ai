import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Deployment, EnsDeployment } from './deployment';

/** Finds the repo's deployments/ folder by walking up from cwd (or DEPLOYMENTS_DIR). */
export function deploymentsDir(): string {
  if (process.env.DEPLOYMENTS_DIR) return resolve(process.env.DEPLOYMENTS_DIR);
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, 'deployments');
    if (existsSync(join(dir, 'pnpm-workspace.yaml')) || existsSync(join(candidate, '31337.json'))) return candidate;
    dir = dirname(dir);
  }
  return join(process.cwd(), 'deployments');
}

export function loadDeployment(chainId: number): Deployment | null {
  const file = join(deploymentsDir(), `${chainId}.json`);
  if (!existsSync(file)) return null;
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  return { ...raw, chainId: Number(raw.chainId), startBlock: Number(raw.startBlock) } as Deployment;
}


export function loadEnsDeployment(chainId: number): EnsDeployment | null {
  const file = join(deploymentsDir(), `ens-${chainId}.json`);
  if (!existsSync(file)) return null;
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  return { ...raw, chainId: Number(raw.chainId), startBlock: Number(raw.startBlock) } as EnsDeployment;
}
