# ---- Build: Oberfläche bauen ----
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run typecheck && npm test && npm run build

# ---- Laufzeit ----
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning \
    DATA_DIR=/data \
    PORT=8080 \
    TZ=Europe/Berlin \
    PUID=99 \
    PGID=100
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY --from=build /app/dist ./dist

VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1

# Startet als root, übergibt /data an PUID:PGID und gibt dann die root-Rechte ab (siehe server/index.ts).
CMD ["node", "server/index.ts"]
