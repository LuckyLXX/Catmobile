FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/tsconfig.json packages/protocol/
COPY packages/protocol/src packages/protocol/src
COPY apps/relay/package.json apps/relay/tsconfig.json apps/relay/
COPY apps/relay/src apps/relay/src
RUN npm ci --workspace @catmobile/protocol --workspace @catmobile/relay --include-workspace-root=false \
  && npm --workspace @catmobile/protocol run build \
  && npm --workspace @catmobile/relay run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/protocol/package.json ./packages/protocol/package.json
COPY --from=build /app/packages/protocol/dist ./packages/protocol/dist
COPY --from=build /app/apps/relay/package.json ./apps/relay/package.json
COPY --from=build /app/apps/relay/dist ./apps/relay/dist
EXPOSE 8787
CMD ["node", "apps/relay/dist/index.js"]
