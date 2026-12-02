# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS build

WORKDIR /app

# The Electron binary is only for the desktop app; the image never runs it.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY scripts ./scripts
COPY backend ./backend
COPY frontend ./frontend
RUN npm run typecheck && npm run build

FROM node:22-alpine AS runtime

ENV NODE_ENV=production \
    TELEMETRY_MODE=offline \
    TELEMETRY_HTTP_PORT=8090 \
    TELEMETRY_LOGS_DIR=/data/logs \
    TELEMETRY_SETTINGS_PATH=/data/settings/settings.json \
    TELEMETRY_ROBOT_TABLE=/data/settings/robot_table.json

WORKDIR /app

COPY package.json ./
COPY proto ./proto
COPY --from=build /app/build ./build
COPY --from=build /app/frontend/dist ./frontend/dist

RUN mkdir -p /data/logs /data/settings \
    && chown -R node:node /app /data

USER node

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const p=process.env.TELEMETRY_HTTP_PORT||8090; fetch('http://127.0.0.1:'+p+'/api/state').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "build/server.mjs"]
