FROM node:20-slim AS builder

RUN apt-get update && apt-get install -y \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./

RUN npm ci

COPY tsconfig.json ./
COPY src/ ./src/

RUN npm run build

FROM node:20-slim AS runtime

RUN apt-get update && apt-get install -y \
    python3 \
    make \
    g++ \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./

RUN npm pkg delete scripts.prepare && npm ci --omit=dev

COPY --from=builder /app/dist ./dist

RUN mkdir -p store/downloads data groups/main groups/global

COPY groups/main/CLAUDE.md ./groups/main/CLAUDE.md
COPY groups/global/CLAUDE.md ./groups/global/CLAUDE.md

ENV NODE_ENV=production

CMD ["node", "dist/index.js"]
