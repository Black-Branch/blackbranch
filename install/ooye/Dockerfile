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
FROM node:22.23.4-alpine3.24@sha256:fe4f6d74e20370acb04ad889077d14d0f64a9c8ea6a42bc60cddf1e844699914 AS build
ARG OOYE_REPO=https://gitdab.com/cadence/out-of-your-element.git
# Upstream tags are vX.Y (package.json says 3.7.0; the tag is v3.7).
ARG OOYE_REF=v3.7
# The tag's commit: a tag moved upstream fails the build instead of changing what is built.
ARG OOYE_COMMIT=2430d60809f6fb914258a64ba07c735831c729b0
# git for the clone; the compiler only for a native module with no prebuilt binary for musl.
RUN apk add --no-cache git python3 make g++
RUN git clone --depth 1 --branch "$OOYE_REF" "$OOYE_REPO" /opt/ooye \
 && actual="$(git -C /opt/ooye rev-parse HEAD)" \
 && if [ "$actual" != "$OOYE_COMMIT" ]; then echo "OOYE $OOYE_REF is commit $actual, not $OOYE_COMMIT: refusing to build" >&2; exit 1; fi \
 && rm -rf /opt/ooye/.git
WORKDIR /opt/ooye
# Production dependencies only. test/ stays: src/stdin.js requires test/data at start.
RUN npm ci --omit=dev --no-audit --no-fund --loglevel=error && npm cache clean --force

FROM node:22.23.4-alpine3.24@sha256:fe4f6d74e20370acb04ad889077d14d0f64a9c8ea6a42bc60cddf1e844699914
LABEL org.opencontainers.image.title="Out Of Your Element (Black Branch build)" \
      org.opencontainers.image.source="https://gitdab.com/cadence/out-of-your-element" \
      org.opencontainers.image.version="3.7.0" \
      org.opencontainers.image.revision="2430d60809f6fb914258a64ba07c735831c729b0" \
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
