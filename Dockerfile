# The images from one file: `server` (the API and the worker), `web` (the
# dashboard), `tools` (first keys, backup and restore), `database` (PostgreSQL
# with members that take over from each other), `cli` (the command line and its
# agent) and `operator` (for Kubernetes).
#
#   docker build --target server .
#
# Behind a proxy that opens TLS, hand its certificate over with
# `--secret id=ca,src=ca.pem`. It is used for the build only.

FROM oven/bun:1.5.0-alpine AS source
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/cli/package.json apps/cli/
COPY apps/operator/package.json apps/operator/
COPY ci/github/package.json ci/github/
COPY packages packages
RUN find packages -mindepth 2 -maxdepth 2 ! -name package.json -exec rm -rf {} +
RUN --mount=type=secret,id=ca sh -c '[ ! -f /run/secrets/ca ] || export NODE_EXTRA_CA_CERTS=/run/secrets/ca; \
  bun install --frozen-lockfile --ignore-scripts'
COPY . .

# The parts of ssh2 in C only make it faster, and it goes on without them. No
# `--splitting`: it changes the order in which modules start.
FROM source AS server-build
RUN bun build apps/api/src/server.ts apps/api/src/worker.ts apps/api/src/administrators.ts apps/api/src/cluster-keys.ts apps/api/src/machine.ts --external cpu-features --external '*.node' --target bun --minify-syntax --sourcemap=linked --outdir /out/server \
  && cp -r packages/db/migrations /out/migrations

FROM source AS web-build
ENV NEXT_TELEMETRY_DISABLED=1
RUN cd apps/web && bun run build

FROM oven/bun:1.5.0-alpine AS server
WORKDIR /app
ENV NODE_ENV=production
COPY --from=server-build /out ./
COPY LICENSE ./
USER bun
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=60s --start-interval=1s \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:4000/ready"]
CMD ["bun", "server/server.js"]

FROM node:26-alpine AS web
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=web-build /src/apps/web/.next/standalone ./
COPY LICENSE ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --start-interval=1s \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:3000/sign-in"]
CMD ["node", "apps/web/server.js"]

FROM postgres:19-alpine AS tools
COPY deploy/tools/ /usr/local/bin/
ENTRYPOINT []

# Patroni is written in Python. It comes with its libraries from an image of the same Alpine.
FROM python:3.14-alpine AS patroni
COPY deploy/database/requirements.txt /
RUN --mount=type=secret,id=ca sh -c '[ ! -f /run/secrets/ca ] || export PIP_CERT=/run/secrets/ca; \
  pip install --no-cache-dir --no-compile --require-hashes -r /requirements.txt' \
  && cd /usr/local/lib/python3.14 \
  && rm -rf test idlelib tkinter turtledemo ensurepip lib2to3 config-3.14* site-packages/pip* \
  && find . -name __pycache__ -prune -exec rm -rf {} +

FROM postgres:19-alpine AS database
COPY --from=patroni /usr/local/lib/python3.14 /usr/local/lib/python3.14
COPY --from=patroni /usr/local/lib/libpython3.14.so.1.0 /usr/local/lib/
COPY --from=patroni /usr/local/bin/python3.14 /usr/local/bin/patroni /usr/local/bin/patronictl /usr/local/bin/
COPY deploy/database/post-init deploy/database/member /usr/local/bin/
RUN ln -s python3.14 /usr/local/bin/python3 && ln -s python3.14 /usr/local/bin/python && python3 -c 'import patroni, psycopg, ssl, ctypes'
ENV PYTHONDONTWRITEBYTECODE=1 PATRONICTL_CONFIG_FILE=/etc/patroni/patroni.yml
USER postgres
EXPOSE 5432 8008
ENTRYPOINT []
CMD ["member"]

FROM source AS programs-build
RUN bun build apps/cli/src/main.ts --external cpu-features --external '*.node' --target bun --minify-syntax --outfile /out/cli.js \
  && bun build apps/operator/src/main.ts --target bun --minify-syntax --outfile /out/operator.js

FROM oven/bun:1.5.0-alpine AS cli
ENV NODE_ENV=production HIRZ_NO_KEYCHAIN=1
COPY --from=programs-build /out/cli.js /app/
# For what a proxy or a gateway keeps. A new volume takes over whose it is.
RUN mkdir /data && chown 65532:65532 /data
COPY LICENSE /app/
USER 65532:65532
ENTRYPOINT ["bun", "/app/cli.js"]

FROM oven/bun:1.5.0-alpine AS operator
ENV NODE_ENV=production
COPY --from=programs-build /out/operator.js /app/
COPY LICENSE /app/
USER 65532:65532
ENTRYPOINT ["bun", "/app/operator.js"]
