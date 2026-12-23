# The Discord bridge: Out Of Your Element (OOYE), a Discord <-> Matrix application service.
# Upstream publishes no image, so the project builds this one (compose service `ooye`, profile
# `discord`): tools/release.mjs image publishes it beside the project's other images and a release's
# box pulls it by digest; a checkout builds it on the box. OOYE is AGPL-3.0-or-later: its source is
# the tag below, unchanged, and stays in the image whole (it is JavaScript: /opt/ooye is the source),
# with its licence (COPYING) and the labels naming where it came from (docs/public/licences.md).
#
# OOYE keeps everything it owns in its WORKING DIRECTORY: registration.yaml and ooye.db (SQLite).
# So the code lives in /opt/ooye and the working directory is /data, the bridge-data volume, owned
# by `bridge` (uid 60793: no login account's, not stream-api's), the user the container runs as (compose
# runs it as .env's BB_BRIDGE_UID: 1000, the image's `node`, on a box whose bridge was not moved yet). The registration is the renderer's
# (/config, read-only): entrypoint.js links it into /data and never writes it, and keeps OOYE
# started through an outage outside the box instead of letting the container crash-loop.
#
# Both base images are pinned by digest here, not at the release cut: the release's pin check reads
# compose.yaml and install/Dockerfile only, and `node:22-alpine` moves.
FROM node:22.24.0-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS build
# git for the clone; the compiler only for a native module with no prebuilt binary for musl. Before the
# ARGs, so a build with another source or version keeps this step from the cache.
RUN apk add --no-cache git python3 make g++
ARG OOYE_REPO=https://gitdab.com/cadence/out-of-your-element.git
# The author's GitHub copy, asked only when the first gives no clone within a minute (gitdab.com answered
# 503 for hours on 2026-12-22). OOYE_COMMIT is what makes it safe: it holds for whichever answered.
ARG OOYE_REPO_FALLBACK=https://github.com/cloudrac3r/out-of-your-element.git
# Upstream tags are the version with a v (package.json says 3.8.3; the tag is v3.8.3; a .0 is left off: v3.8).
ARG OOYE_REF=v3.8.3
# The tag's commit: a tag moved upstream fails the build instead of changing what is built.
ARG OOYE_COMMIT=b2b2c84a58d9a2ad3bb670c12ed2c08c797b0ef6
RUN from="$OOYE_REPO"; \
    if ! timeout 60 git clone --depth 1 --branch "$OOYE_REF" "$from" /opt/ooye; then \
      from="$OOYE_REPO_FALLBACK"; rm -rf /opt/ooye; \
      if ! timeout 300 git clone --depth 1 --branch "$OOYE_REF" "$from" /opt/ooye; then \
        echo "OOYE $OOYE_REF: no clone from $OOYE_REPO or $from: nothing to build" >&2; exit 1; \
      fi; \
    fi; \
    echo "OOYE $OOYE_REF: cloned from $from" \
 && actual="$(git -C /opt/ooye rev-parse HEAD)" \
 && if [ "$actual" != "$OOYE_COMMIT" ]; then echo "OOYE $OOYE_REF is commit $actual, not $OOYE_COMMIT: refusing to build" >&2; exit 1; fi \
 && rm -rf /opt/ooye/.git
WORKDIR /opt/ooye
# Production dependencies only. test/ stays: src/stdin.js requires test/data at start.
# OOYE_SEMVER: sharp's semver, moved past what OOYE's lockfile names (7.8.5: CVE-2026-137201). Drop it
# when an OOYE release's own lockfile holds 7.8.6 or later.
ARG OOYE_SEMVER=7.8.6
RUN npm ci --omit=dev --no-audit --no-fund --loglevel=error \
 && npm install --no-save --omit=dev --no-audit --no-fund --loglevel=error "semver@$OOYE_SEMVER" \
 && test "$(node -p 'require("semver/package.json").version')" = "$OOYE_SEMVER" \
 && node -e 'require("sharp")' && npm cache clean --force

FROM node:22.24.0-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75
# The image runs node and nothing else of Node's tooling: npm, npx, corepack and yarn stay in the build
# stage (the bridge and the janitor start with node; the host command's `compose exec` calls node, cat
# or sh). npm's own dependencies are what scanners would report against the image. apk, Alpine's own
# package manager, stays. The build fails if any of them is still on the PATH.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-v* \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && for t in npm npx corepack yarn yarnpkg pnpm; do if command -v "$t"; then echo "$t is still in the image" >&2; exit 1; fi; done
# Alpine's own fixes, as of the build: the pinned Node image is rebuilt less often than Alpine publishes
# security updates (measured 2026-12-02: its OpenSSL was three fixes behind). The pre-release check
# scans what was built. BB_BUILD_DAY keeps Docker from reusing an old day's result of this step
# (tools/release.mjs image passes the day).
ARG BB_BUILD_DAY=
RUN : "updates as of ${BB_BUILD_DAY}" && apk upgrade --no-cache
LABEL org.opencontainers.image.title="Out Of Your Element (Black Branch build)" \
      org.opencontainers.image.source="https://gitdab.com/cadence/out-of-your-element" \
      org.opencontainers.image.version="3.8.3" \
      org.opencontainers.image.revision="b2b2c84a58d9a2ad3bb670c12ed2c08c797b0ef6" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.description="Out Of Your Element with Black Branch's files beside it; what is in it and under which license: /opt/blackbranch-ooye/NOTICE.md"
COPY --from=build /opt/ooye /opt/ooye
# The bundle's files beside OOYE (never inside its tree): the first process, setup's non-Discord
# half, the host's reader of what the bridge has linked (links.js), the panel's link calls (link.js),
# its reads of Discord itself (discord-read.js: the bot, and one server for the import), and the
# door that offers the reader and the calls to a site on another machine (door.js: shut unless the
# settings folder holds its key, which the bundle never writes), and behind the door the forum
# mirror's relay (forum.js: silent until the site pairs a forum and switches it on). And the media
# janitor (janitor.js): its own program, its own user — the one holder of the homeserver admin token
# the mirror needs to delete a file it copied from Discord, which the bridge's own user never reads.
COPY entrypoint.js init.js links.js link.js discord-read.js door.js forum.js forum-media.js janitor.js janitor-check.js NOTICE.md /opt/blackbranch-ooye/
# The janitor's own user (uid 1001): its token file is mounted readable by it alone (compose.yaml).
RUN addgroup -S -g 1001 janitor && adduser -S -D -H -u 1001 -G janitor janitor
# The bridge's own user (uid 60793).
RUN addgroup -S -g 60793 bridge && adduser -S -D -H -u 60793 -G bridge bridge
# Its socket's folder: the janitor's, entered by the bridge's group and nobody else; setgid, so the
# socket it makes there belongs to that group. A new janitor-socket volume takes this (the janitor sets
# the folder's group again at start, to the group it is given: BB_JANITOR_SOCKET_GROUP).
RUN mkdir -p /run/janitor && chown janitor:bridge /run/janitor && chmod 2750 /run/janitor
# A new bridge-data volume takes this directory's owner on its first mount.
RUN mkdir -p /data && chown bridge:bridge /data
USER 60793:60793
WORKDIR /data
VOLUME /data
# One port: the application service Synapse pushes to, and the bridge's web page (caddy, /bridge/).
EXPOSE 6693
CMD ["node", "/opt/blackbranch-ooye/entrypoint.js"]
