FROM node:24-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates fonts-dejavu-core git \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .

ENV NODE_ENV=production AGENT_CONFIG=/config/config.json CLAUDE_CONFIG_DIR=/config/claude
USER node

HEALTHCHECK --interval=60s --start-period=60s \
  CMD test -n "$(find /config/heartbeat -mmin -5 2>/dev/null)"

CMD ["node", "app.js"]
