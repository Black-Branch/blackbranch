# Licenses of the software in the bundle's images

Black Branch itself is under the GNU Affero General Public License, version 3 only (see the
repository's LICENSE). The project publishes five images: the site, stream-api, stream-ingest, the
backup image and the Discord bridge. A release's server downloads them; a checkout builds the same
images on its own server. Each image also holds software made by others, unchanged, under its own
license. This page lists that software, where its license travels in the image, and where its source is.
The same list is in the images themselves: `/usr/share/licenses/blackbranch/NOTICE.md` (from
`install/licences/NOTICE.md`), and the bridge's own `/opt/blackbranch-ooye/NOTICE.md` (from
`install/ooye/NOTICE.md`). Each image's labels name its source and its own code's license.

## The site, stream-api and stream-ingest

- **The operating system:** the Debian packages of the `node:*-trixie-slim` base image. Each package's
  copyright and license stays in the image at `/usr/share/doc/<package>/copyright`, and `dpkg -l` lists
  them. Some are under the GNU GPL. Their source is Debian's, at sources.debian.org (and
  snapshot.debian.org for an exact older version).
- **Node.js:** MIT, together with the licenses of what it bundles. The text is at `/usr/local/LICENSE`.
- **npm packages:** each under its own license. In stream-api and stream-ingest it sits beside the
  package in `node_modules/`.
- **stream-ingest's browser:** Playwright (Apache-2.0) and the headless Chromium shell it installs
  (BSD-3-Clause and the licenses that ship with it), plus the Debian packages Playwright installs for it.
- **stream-ingest's Twitch chat client:** one file vendored from Social Stream Ninja, GPL-3.0, with
  marked local extensions (`stream-ingest/vendor/socialstream/`: the file, `VENDOR.md` with the pinned
  commit, and the GPL's text in `LICENSE`). It stays under the GPL; the two licenses' section 13 lets it
  be combined with the AGPL code around it. Source: <https://github.com/steveseguin/social_stream>, and
  the file itself in this repository and in the image at `/app/vendor/socialstream/`.
- **stream-api's ffmpeg:** FFmpeg and the libraries it needs, as Debian packages them (LGPL and GPL
  parts). Each one's license is at `/usr/share/doc/<package>/copyright`, like the other Debian packages.

## The backup image

- **The base:** `pgvector/pgvector:pg18` at the digest `install/compose.yaml` pins (pgvector 0.8.7 on Debian 12), carrying PostgreSQL 18's client and server programs (the
  PostgreSQL License), pgvector (the PostgreSQL License), and Debian packages including the OpenSSH
  client and libatomic. Each package's notice is at `/usr/share/doc/<package>/copyright`.
- **restic:** BSD-2-Clause. Its license, which must travel with the binary, is at
  `/usr/share/licenses/blackbranch/restic-LICENSE`. Source: <https://github.com/restic/restic>, the
  tag `install/Dockerfile` names, built with golang.org/x/net and github.com/pkg/sftp raised to the
  versions that Dockerfile names.
- **Node.js:** MIT. The text is at `/usr/share/licenses/blackbranch/node-LICENSE`.

## Out Of Your Element (the Discord bridge)

- **What it is:** the bridge between your Discord server and your site's chat. It runs only when the
  Discord bridge is switched on (`discord` in `COMPOSE_PROFILES`).
- **License:** GNU Affero General Public License, version 3 or later (`AGPL-3.0-or-later`).
  Copyright Cadence and its contributors. The license text is the file `COPYING` at the root of its
  source, and it stays in the image at `/opt/ooye/COPYING`.
- **Source:** <https://gitdab.com/cadence/out-of-your-element>, tag `v3.8.3`, commit
  `b2b2c84a58d9a2ad3bb670c12ed2c08c797b0ef6`. The same tag and commit are at
  <https://github.com/cloudrac3r/out-of-your-element>, used when the first does not answer.
  - The bridge's image is built from exactly that commit. `install/ooye/Dockerfile` refuses to build
    if the tag names any other, at either address.
  - The image carries that source whole at `/opt/ooye`. It is JavaScript, so what runs is the source.
  - Its labels name where it came from.
- **Its npm packages:** each under its own license, in `/opt/ooye/node_modules/`. They include
  prebuilt binaries: sharp's libvips (LGPL-3.0-or-later) and better-sqlite3 (MIT).
- **The operating system:** the Alpine packages of the `node:*-alpine` base image. Some are under
  the GNU GPL, such as BusyBox. Their source is Alpine's (aports, at that Alpine release).
- **Black Branch does not change its code.** The files beside it in `/opt/blackbranch-ooye/` (the
  entrypoint, its setup step, the link and read helpers, the door, the forum relay and the media
  janitor) are Black Branch's own, under Black Branch's license.
- **Your part, if you change it:** the bridge's web page is reachable by the people who use your
  site. If you run a changed copy, the AGPL asks you to offer them the source of your changed version.
  Unchanged, the link above is that source.
- **The bot's description:** the bridge's author asks that the Discord bot's description says
  **Powered by OOYE** (the bridge's own setup checks for it). Put it in the description of your bot
  in the Discord Developer Portal.
