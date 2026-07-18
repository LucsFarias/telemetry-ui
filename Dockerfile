# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS build

WORKDIR /app/telemetry-ui

COPY telemetry-ui/package.json telemetry-ui/package-lock.json ./
COPY telemetry-ui/web/package.json telemetry-ui/web/package-lock.json ./web/
RUN npm ci && npm --prefix web ci

COPY telemetry-ui/tsconfig.json ./
COPY telemetry-ui/src ./src
COPY telemetry-ui/proto ./proto
COPY telemetry-ui/web/index.html telemetry-ui/web/vite.config.js ./web/
COPY telemetry-ui/web/public ./web/public
COPY telemetry-ui/web/src ./web/src

RUN npm --prefix web run build && npx tsc --noEmit

FROM node:22-alpine AS runtime

ENV NODE_ENV=production \
    TELEMETRY_MODE=offline \
    TELEMETRY_HTTP_PORT=8090 \
    TELEMETRY_LOGS_DIR=/data/logs \
    TELEMETRY_SETTINGS_PATH=/data/settings/settings.json

WORKDIR /app/telemetry-ui

COPY telemetry-ui/package.json telemetry-ui/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/telemetry-ui/src ./src
COPY --from=build /app/telemetry-ui/proto ./proto
COPY --from=build /app/telemetry-ui/web/dist ./web/dist

RUN mkdir -p /data/logs /data/settings \
    && chown -R node:node /app/telemetry-ui /data

USER node

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const p=process.env.TELEMETRY_HTTP_PORT||8090; fetch('http://127.0.0.1:'+p+'/api/state').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["npm", "start"]
