# Admin-panel control-plane container.
# Plain Node 20 ESM + Hono + better-sqlite3. The CLI shells out to
# `docker compose` over the bind-mounted docker socket, so the image carries
# the docker client + compose plugin.

FROM node:20-alpine

# - python3/make/g++: build deps for better-sqlite3 native module
# - docker-cli + docker-cli-compose: for `docker compose -f ... up -d`
# - sqlite: for poking at the admin DB during debugging
RUN apk add --no-cache python3 make g++ docker-cli docker-cli-compose sqlite

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY src ./src

ENV PORT=8001
EXPOSE 8001

# Default to the HTTP server; CLI is invoked via
#   docker exec admin-panel node /app/src/cli.js <command>
CMD ["node", "src/server.js"]
