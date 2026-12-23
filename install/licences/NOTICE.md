# Notices for the Black Branch images

Black Branch's own code is under the GNU Affero General Public License, version 3 only (`LICENSE`,
at `/app/LICENSE` in the site, stream-api and stream-ingest images; its source is the public
repository, github.com/Black-Branch/blackbranch). Each image also carries software made by others,
unchanged, under its own license. This file is in the site, stream-api, stream-ingest and backup images at
`/usr/share/licenses/blackbranch/NOTICE.md` (the bridge has its own, below), and `docs/public/licences.md` says the same
for people reading the repository.

## Every image built on `node` (the site, stream-api, stream-ingest)

- **Debian packages** of the `node:*-trixie-slim` base image, unchanged. Each package's copyright
  and license is in `/usr/share/doc/<package>/copyright`; `dpkg -l` lists them. Some are under the
  GNU GPL; their source is Debian's, at sources.debian.org and snapshot.debian.org for the exact
  version listed.
- **Node.js** (MIT and the licenses of what it bundles): `/usr/local/LICENSE`.
- **npm packages** the code depends on, each under its own license, beside it in `node_modules/`.
- stream-ingest also carries **Playwright** (Apache-2.0) and its headless **Chromium** shell (BSD-3-Clause
  and the licenses listed with it), plus the Debian packages Playwright installs for it.
- stream-ingest also carries one file vendored from **Social Stream Ninja**
  (github.com/steveseguin/social_stream, GPL-3.0, with marked local extensions):
  `/app/vendor/socialstream/providers/twitch/chatClient.js`, with the pinned commit in `VENDOR.md` and the
  GPL's text in `LICENSE` beside it.
- stream-api also carries **FFmpeg** and the libraries it needs, Debian's packages (LGPL and GPL
  parts, as Debian builds it): `/usr/share/doc/<package>/copyright`, same place.

## The backup image (`pgvector/pgvector:pg18` base, pgvector 0.8.7 on Debian 12)

- **PostgreSQL** 18 client and server programs (the PostgreSQL License) and **pgvector** (the
  PostgreSQL License), with the base's other Debian packages: `/usr/share/doc/<package>/copyright`.
- **OpenSSH client** and **libatomic** (Debian packages, same place).
- **restic** (BSD-2-Clause): `/usr/share/licenses/blackbranch/restic-LICENSE`, the license its
  binary must travel with. Source: github.com/restic/restic, the tag the release's Dockerfile names,
  built with golang.org/x/net and github.com/pkg/sftp raised to the versions that Dockerfile names.
- **Node.js** (MIT): `/usr/share/licenses/blackbranch/node-LICENSE`.

## The Discord bridge

Its own notice is `install/ooye/NOTICE.md`, in its image at `/opt/blackbranch-ooye/NOTICE.md`.
