# syntax=docker/dockerfile:1
# The bundle's images (context = the release root). Four targets: backup (restic, Postgres 18's
# tools and node — install/backup/run.sh), stream-api, stream-ingest and web (the site). Each is the
# same image for every install: tools/release.mjs image builds them once and publishes them, a
# release names each by digest and the box pulls it; only a checkout builds them on the box.
# Base images are pinned by tag here; a release pins them by digest.
ARG NODE_IMAGE=node:26.15.1-trixie-slim

FROM ${NODE_IMAGE} AS base
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 NPM_CONFIG_UPDATE_NOTIFIER=false
# The distribution's own fixes, as of the build: an upstream image is rebuilt less often than Debian
# publishes security updates (measured 2026-12-02: every base here was behind on packages with a
# fix out). The pre-release check scans what was built, so a release says which versions it holds.
# BB_BUILD_DAY: Docker keeps this step's result for as long as its text is the same, so without it a
# later release would reuse an old day's updates. tools/release.mjs image passes the day; a build
# without it (a checkout) takes the updates of the day its cache was made.
ARG BB_BUILD_DAY=
RUN : "updates as of ${BB_BUILD_DAY}" \
 && apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/*
# The services' own account (task 97): uid and gid 60790, which no login account has (the base image's
# `node`, uid 1000, is on most servers the first person's account, and an account with a running
# process's uid can read its environment). Compose runs each service as .env's BB_APP_UID (60790; a
# box from before keeps 1000 until its folders are moved), so `node` stays for that.
RUN groupadd -g 60790 blackbranch \
 && useradd -u 60790 -g 60790 -M -d /home/blackbranch -s /usr/sbin/nologin blackbranch \
 && mkdir -p /home/blackbranch && chown 60790:60790 /home/blackbranch && chmod 700 /home/blackbranch
WORKDIR /app

# ── runtime ─────────────────────────────────────────────────────────────────────────────────
# What the services' images are built on: base without the package manager. Nothing in an install
# runs npm, npx, corepack or yarn after the build (the services start with node; every compose
# command, health check and host-command `compose exec`/`run` calls node, sh or a script), and the base
# image's npm carries its own dependencies, which scanners report against every image holding it. So
# npm runs only in the stages that install dependencies (FROM base) and the images run FROM here. The
# build fails if any of the tools is still on the PATH (a newer base image that adds one).
FROM base AS runtime
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-v* \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && for t in npm npx corepack yarn yarnpkg pnpm; do if command -v "$t"; then echo "$t is still in the image" >&2; exit 1; fi; done

# ── backup ──────────────────────────────────────────────────────────────────────────────────
# Kept ahead of the app stages: a builder without BuildKit builds every stage before its target.
# The Postgres image is the database's own, so pg_dump/pg_restore match the server, and its server
# binaries run the scratch database `restore --verify` loads a snapshot into. restic is one static
# binary; node (with libatomic, which the official build needs) judges the restored copy; ssh is
# for an SFTP target. The scripts are not baked in: run.sh is mounted from the release.
# restic is built here from upstream's source with the newest Go of its line, by the command
# upstream's helpers/build-release-binaries runs for its release binary (CGO_ENABLED=0, -ldflags
# "-s -w", -tags selfupdate,disable_grpc_modules, ./cmd/restic; no -trimpath, no -X): upstream's
# binary keeps its release's Go and modules until upstream's next release, and the pre-release image
# scan refuses those meanwhile (2026-12-12). The source is checked against the sha256 upstream signs
# (SHA256SUMS, signed with the key restic's SECURITY.md names). Only modules an open advisory names are
# raised (`go get` moves what they require with them, verified against Go's checksum database).
FROM golang:1.27.5-trixie@sha256:0927a69e8e51ee2a7c8a9eebd81faf0dc9b363f3192a7e84f8c9b41635565f3c AS restic
ARG RESTIC_VERSION=0.20.0
ARG RESTIC_SHA256=7def5bbe05e62640f7b030b865b6f304701fd876f7836f5a6a603b56e1f4e30a
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
RUN curl -fsSL -o /tmp/restic.tar.gz "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic-${RESTIC_VERSION}.tar.gz" \
 && echo "${RESTIC_SHA256}  /tmp/restic.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/restic.tar.gz --strip-components=1 && rm /tmp/restic.tar.gz \
 && go get golang.org/x/net@v0.64.0 github.com/pkg/sftp@v1.13.13 \
 && go build -o /restic -ldflags "-s -w" -tags selfupdate,disable_grpc_modules ./cmd/restic \
 && /restic version
# The database's image as install/compose.yaml pins it (held at pgvector 0.8.7 on Debian 12; see there).
FROM pgvector/pgvector:pg18@sha256:38681dc6eaf55308e2a4c6de392d131652dcfac70e1263e35cd9b5ea3fe39782 AS backup
# The distribution's fixes as of the build (see base), except Postgres's own packages: those stay the
# database image's, so the tools here are the server's exact version; a fix to Postgres itself
# arrives with upstream's image.
ARG BB_BUILD_DAY=
RUN : "updates as of ${BB_BUILD_DAY}" \
 && apt-get update \
 && apt-mark hold $(dpkg-query -W -f='${db:Status-Abbrev} ${Package}\n' 'postgresql*' 'libpq*' | awk '$1 == "ii" { print $2 }') \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends openssh-client libatomic1 \
 && rm -rf /var/lib/apt/lists/*
# gosu is the database image's own start-up helper; nothing here runs it (run.sh changes user with
# su). It is removed so the image does not carry a program it never uses, with that program's flaws
# (GHSA-mjcv-p78q-w5fw, 2026-12-02: the pre-release check refused the image over it).
RUN rm -f /usr/local/bin/gosu
COPY --from=restic /restic /usr/local/bin/restic
COPY --from=base /usr/local/bin/node /usr/local/bin/node
# The notices the binaries copied in must travel with (restic's BSD-2-Clause, Node.js's licence);
# the base image's Debian packages keep theirs in /usr/share/doc/<package>/copyright.
COPY --from=base /usr/local/LICENSE /usr/share/licenses/blackbranch/node-LICENSE
COPY install/licences/restic-LICENSE /usr/share/licenses/blackbranch/restic-LICENSE
LABEL org.opencontainers.image.source="https://github.com/Black-Branch/blackbranch" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.description="Black Branch backup image; other software in it, each under its own license: /usr/share/licenses/blackbranch/NOTICE.md"
COPY install/licences/NOTICE.md /usr/share/licenses/blackbranch/NOTICE.md
ENTRYPOINT ["bash", "/bb-backup/run.sh"]

# ── stream-api ──────────────────────────────────────────────────────────────────────────────
FROM base AS stream-api-deps
COPY stream-api/package.json stream-api/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --loglevel=error

FROM runtime AS stream-api
# ffmpeg: the hearing (recording-hearing.js) reads a past stream's recording with it, to place the
# recording on the stream's clock by its sound. Debian's package, only in this image.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
COPY --from=stream-api-deps /app/node_modules ./node_modules
COPY stream-api/ ./
COPY LICENSE /app/LICENSE
LABEL org.opencontainers.image.source="https://github.com/Black-Branch/blackbranch" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.description="Black Branch stream-api; other software in it, each under its own license: /usr/share/licenses/blackbranch/NOTICE.md"
COPY install/licences/NOTICE.md /usr/share/licenses/blackbranch/NOTICE.md
# /data: the media volume (TTS scratch and clips). Created here so a new volume inherits the owner.
RUN mkdir -p /data && chown 60790:60790 /data
USER 60790:60790
EXPOSE 3001
CMD ["node", "index.js"]

# ── stream-ingest ───────────────────────────────────────────────────────────────────────────
# The YouTube chat reader IS a headless Chromium (platforms/youtube.js), and Kick's channel lookup
# falls back to one (platforms/kick.js): without it YouTube cannot be read at all. So the image
# carries Playwright's headless Chromium shell — the browser `headless: true` launches — at the
# revision the lockfile's Playwright names (npm's postinstall download is skipped; this one is
# explicit, with the system libraries it needs via --with-deps, so it runs in the image itself, with
# the lockfile's own Playwright command and node — no npx). It lives in /ms-playwright, readable by
# the account the service runs as.
FROM base AS stream-ingest-deps
COPY stream-ingest/package.json stream-ingest/package-lock.json ./
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --omit=dev --no-audit --no-fund --loglevel=error

FROM runtime AS stream-ingest
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=stream-ingest-deps /app/node_modules ./node_modules
RUN node_modules/.bin/playwright install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/*
COPY stream-ingest/ ./
COPY LICENSE /app/LICENSE
LABEL org.opencontainers.image.source="https://github.com/Black-Branch/blackbranch" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.description="Black Branch stream-ingest; other software in it, each under its own license: /usr/share/licenses/blackbranch/NOTICE.md"
COPY install/licences/NOTICE.md /usr/share/licenses/blackbranch/NOTICE.md
USER 60790:60790
CMD ["node", "index.js"]

# ── web ─────────────────────────────────────────────────────────────────────────────────────
# The site, built ONCE for every install: `next build` runs here with
# no install value at all — the site's name, origins, legal details and the rest are read from the
# container's environment when the server starts (web/app/lib/installValues.ts), and every page is
# rendered at request time. So a published release pulls this one image by digest, and the box
# never builds the site (a ~3 GB build does not fit a 4 GB box). The fonts are in the
# repo: `next build` fetches nothing. An install's own files (its icons, its points icon) are not in
# the image — compose mounts the box's site-files/ at public/site-files.
FROM base AS web-build
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN NODE_ENV=development npm ci --no-audit --no-fund --loglevel=error
COPY web/ ./
# The gates (`npm run build` = check:all + next build) are the release's CI, not the image's.
RUN npx --no-install next build \
 && test -f .next/standalone/server.js \
 && rm -rf .next/standalone/.next/cache

FROM runtime AS web
WORKDIR /app
COPY --from=web-build /src/web/.next/standalone ./
COPY --from=web-build /src/web/.next/static ./.next/static
COPY --from=web-build /src/web/public ./public
# The licence travels with the code (AGPL-3.0; the release copy puts it at the context's root).
COPY LICENSE /app/LICENSE
LABEL org.opencontainers.image.source="https://github.com/Black-Branch/blackbranch" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.description="Black Branch site (web); other software in it, each under its own license: /usr/share/licenses/blackbranch/NOTICE.md"
COPY install/licences/NOTICE.md /usr/share/licenses/blackbranch/NOTICE.md
# The server's own cache (a volume in compose), and the mount point for the install's own files.
RUN mkdir -p .next/cache public/site-files && chown 60790:60790 .next/cache
USER 60790:60790
EXPOSE 3000
CMD ["node", "server.js"]
