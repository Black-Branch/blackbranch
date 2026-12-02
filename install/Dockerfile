# syntax=docker/dockerfile:1
# The bundle's images (context = the release root). Four targets: backup (restic, Postgres 18's
# tools and node — install/backup/run.sh), stream-api, stream-ingest and web (the site). Each is the
# same image for every install: tools/release.mjs image builds them once and publishes them, a
# release names each by digest and the box pulls it; only a checkout builds them on the box.
# Base images are pinned by tag here; a release pins them by digest.
ARG NODE_IMAGE=node:26.11.1-trixie-slim

FROM ${NODE_IMAGE} AS base
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 NPM_CONFIG_UPDATE_NOTIFIER=false
# The services' own account (task 97): uid and gid 60790, which no login account has (the base image's
# `node`, uid 1000, is on most servers the first person's account, and an account with a running
# process's uid can read its environment). Compose runs each service as .env's BB_APP_UID (60790; a
# box from before keeps 1000 until its folders are moved), so `node` stays for that.
RUN groupadd -g 60790 blackbranch \
 && useradd -u 60790 -g 60790 -M -d /home/blackbranch -s /usr/sbin/nologin blackbranch \
 && mkdir -p /home/blackbranch && chown 60790:60790 /home/blackbranch && chmod 700 /home/blackbranch
WORKDIR /app

# ── backup ──────────────────────────────────────────────────────────────────────────────────
# Kept ahead of the app stages: a builder without BuildKit builds every stage before its target.
# The Postgres image is the database's own, so pg_dump/pg_restore match the server, and its server
# binaries run the scratch database `restore --verify` loads a snapshot into. restic is one static
# binary; node (with libatomic, which the official build needs) judges the restored copy; ssh is
# for an SFTP target. The scripts are not baked in: run.sh is mounted from the release.
FROM restic/restic:0.19.1 AS restic
FROM pgvector/pgvector:pg18 AS backup
RUN apt-get update && apt-get install -y --no-install-recommends openssh-client libatomic1 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=restic /usr/bin/restic /usr/local/bin/restic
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
FROM base AS stream-api
COPY stream-api/package.json stream-api/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --loglevel=error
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
# explicit, with the system libraries it needs via --with-deps). It lives in /ms-playwright,
# readable by the account the service runs as.
FROM base AS stream-ingest
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY stream-ingest/package.json stream-ingest/package-lock.json ./
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --omit=dev --no-audit --no-fund --loglevel=error \
 && npx --no-install playwright install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm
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

FROM base AS web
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
