# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json ./web/
RUN npm ci && npm --prefix web ci

COPY tsconfig.json ./
COPY src ./src
COPY proto ./proto
COPY web/index.html web/vite.config.js ./web/
COPY web/public ./web/public
COPY web/src ./web/src

RUN npm --prefix web run build && npx tsc --noEmit

FROM node:22-alpine AS runtime

ENV NODE_ENV=production \
    TELEMETRY_MODE=offline \
    TELEMETRY_HTTP_PORT=8090 \
    TELEMETRY_LOGS_DIR=/data/logs \
    TELEMETRY_SETTINGS_PATH=/data/settings/settings.json

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/src ./src
COPY --from=build /app/proto ./proto
COPY --from=build /app/web/dist ./web/dist

RUN mkdir -p /data/logs /data/settings \
    && chown -R node:node /app /data

USER node

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const p=process.env.TELEMETRY_HTTP_PORT||8090; fetch('http://127.0.0.1:'+p+'/api/state').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["npm", "start"]
