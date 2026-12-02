# Notice for the Black Branch build of the Discord bridge

The files in `/opt/blackbranch-ooye/` are Black Branch's own, under the GNU Affero General Public
License, version 3 only; their source is the public repository, github.com/Black-Branch/blackbranch
(`install/ooye/`). The rest of the image is software made by others, unchanged:

- **Out Of Your Element** (AGPL-3.0-or-later), unchanged, its whole source at `/opt/ooye` with its
  license at `/opt/ooye/COPYING`; the labels name its upstream and commit. Its npm packages are
  beside it in `/opt/ooye/node_modules/`, each with its own license, among them prebuilt binaries:
  sharp's **libvips** (LGPL-3.0-or-later) and **better-sqlite3** (MIT).
- **Alpine packages** of the base image (some under the GNU GPL, such as BusyBox): their source is
  Alpine's (aports, at the base image's Alpine release). `apk info -vv` lists them.
