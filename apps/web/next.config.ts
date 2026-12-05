import type { NextConfig } from 'next';
import path from 'node:path';

const root = path.resolve(process.cwd(), '../..');

const config: NextConfig = {
  // a self-contained server for the Docker image (see Dockerfile)
  output: 'standalone',
  transpilePackages: ['@perp2ai/core'],
  serverExternalPackages: ['@hashgraph/sdk'],
  outputFileTracingRoot: root,
  turbopack: { root },
  env: { DEPLOYMENTS_DIR: path.join(root, 'deployments') },
};

export default config;
