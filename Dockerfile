FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /data && chown node:node /data
ENV DB_FILE=/data/cricpulse.sqlite
# On Railway, mount /data in service settings and set RAILWAY_RUN_UID=0
# for write access to the root-owned mount. Other hosts default to node.
USER node
EXPOSE 3000
CMD ["node","server.mjs"]
