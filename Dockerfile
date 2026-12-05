# syntax=docker/dockerfile:1.7
# Two images from one build: `web` (Next.js standalone server) and `agents` (indexers, relayer,
# market makers, liquidator, ...; pick one with the command, e.g. `src/indexer.ts`).
#   docker compose build && docker compose up -d
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY agents/package.json agents/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

FROM deps AS source
COPY packages packages
COPY agents agents
COPY apps/web apps/web
COPY deployments deployments

FROM source AS web-build
# inlined into the browser bundle at build time
ARG NEXT_PUBLIC_CHAIN_ID=296
ARG NEXT_PUBLIC_RPC_URL=https://testnet.hashio.io/api
ENV NEXT_PUBLIC_CHAIN_ID=$NEXT_PUBLIC_CHAIN_ID NEXT_PUBLIC_RPC_URL=$NEXT_PUBLIC_RPC_URL
RUN pnpm --filter @perp2ai/web build

FROM node:22-bookworm-slim AS web
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
COPY --from=web-build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=web-build --chown=node:node /app/apps/web/public ./apps/web/public
COPY --chown=node:node deployments ./deployments
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3000/api/v1').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]

# agents only need their own production dependencies (tsx runs the TypeScript in-process)
FROM base AS agents-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY agents/package.json agents/
# then drop pnpm's caches and the React Native tooling that @hashgraph/sdk lists as an optional peer
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod --filter "@perp2ai/agents..." \
 && rm -rf /root/.cache /root/.local/share/pnpm \
    node_modules/.pnpm/react-native@* node_modules/.pnpm/@react-native* node_modules/.pnpm/hermes-* \
    node_modules/.pnpm/react-devtools-core@* node_modules/.pnpm/fb-dotslash@*

FROM agents-deps AS agents
COPY packages packages
COPY agents agents
COPY deployments deployments
ENV NODE_ENV=production PERP2AI_MODE=hedera BIND_HOST=0.0.0.0
WORKDIR /app/agents
USER node
# one node process per agent (tsx loaded in-process); pick the agent with the command
ENTRYPOINT ["node", "--import", "tsx"]
CMD ["src/indexer.ts"]
