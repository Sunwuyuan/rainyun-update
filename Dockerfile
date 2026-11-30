FROM node:22-bookworm-slim AS build
WORKDIR /app/platform
COPY platform/package*.json ./
RUN npm ci
COPY platform/ ./
COPY src/ /app/src/
COPY package.json /app/package.json
RUN npm test && npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json ./
COPY src/ src/
COPY bin/ bin/
COPY deploy/base.json deploy/watch.sh deploy/
COPY --from=build /app/platform/package.json /app/platform/server.js /app/platform/store.js /app/platform/migrate-sqlite.js /app/platform/updates.js /app/platform/worker.js platform/
COPY --from=build /app/platform/node_modules platform/node_modules/
COPY --from=build /app/platform/dist platform/dist/
RUN command -v flock && mkdir -p /app/data /app/releases /var/lib/rainyun-console /var/lib/magpie-release-feed && chown node:node /app/data /app/releases /var/lib/rainyun-console /var/lib/magpie-release-feed
USER node
ENV NODE_ENV=production LISTEN_HOST=0.0.0.0 DATA_DIR=/var/lib/rainyun-console RELEASE_FEED=/var/lib/magpie-release-feed/current.json
EXPOSE 4381
CMD ["node", "platform/server.js"]
