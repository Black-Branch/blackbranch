# The sign-in service's page templates (MAS 1.30.0, modified)

This folder is the complete template folder of the Matrix Authentication Service (MAS), the sign-in service the
bundle runs, with a few lines Black Branch adds. The bundle's renderer copies it into `rendered/mas/templates` at
every render, and MAS's config names it (`templates.path: /config/templates`, `install/matrix/render.sh`).

- **Where it comes from:** [element-hq/matrix-authentication-service](https://github.com/element-hq/matrix-authentication-service),
  tag **`v1.30.0`**, folder `templates/`. It is the same folder the image
  `ghcr.io/element-hq/matrix-authentication-service:1.30.0` holds at `/usr/local/share/mas-cli/templates/`
  (`docker cp` from the image, byte-identical to the tag).
- **Licence:** MAS's own, as each file's header says: `AGPL-3.0-only OR LicenseRef-Element-Commercial`, copyright New
  Vector Ltd., Element Creations Ltd. and The Matrix.org Foundation C.I.C. Black Branch uses it under the AGPL-3.0, its own licence (the
  `LICENSE` at the root of this repository). Every original header is kept.
- **What Black Branch changed:** only lines ending in `{#bb#}`. Each changed file starts with a one-line notice saying
  so, and when (AGPL-3.0 section 5a). Every other line is upstream's, verbatim. `install/mas-templates.test.mjs`
  proves it: it removes the marked lines from each file and compares the rest with the upstream hash in
  `../mas-templates.sha256`, and it checks that only the files it names carry marked lines.
  - `pages/upstream_oauth2/do_register.html`: "Already have an account here? Sign in to it", and the same offer on a
    taken name. Both open MAS's own link mode, which links the provider to the account signed in to.
  - `pages/login.html`: the link mode's heading reads the provider MAS passes (`next.provider`; MAS's own page,
    unchanged from 1.26.0 to 1.30.0, answers 500 there), and the site's "add a way to sign in" sign-in offers a password only.
  - `base.html`: text fields at least 16 px on a phone, so an iPhone does not zoom in on focus. The sign-up form
    (drawn by MAS's script since 1.28.0, with generated class names) is reached by its page's `#register-form`.

## Refreshing it for a new MAS image
Do this before raising the image tag in `install/compose.yaml`. The test fails while the two disagree.

1. Copy the new image's folder over this one, keeping this README:
   ```bash
   v=1.31.0   # the new tag
   d=$(mktemp -d); cid=$(docker create ghcr.io/element-hq/matrix-authentication-service:$v)
   docker cp "$cid:/usr/local/share/mas-cli/templates/." "$d/"; docker rm "$cid" >/dev/null
   ```
2. Write the new manifest, from the untouched copy:
   ```bash
   (cd "$d" && find . -type f | LC_ALL=C sort | xargs sha256sum | sed 's|  \./|  |') > install/matrix/mas-templates.sha256
   ```
3. Replace the folder's files with `$d`'s. Then apply the `{#bb#}` lines again to the three files above, by hand, reading
   upstream's changes to each. Write each notice line with the new version and date.
4. Set `TEMPLATES_FROM` in `install/mas-templates.test.mjs` to the new version. Raise the tag in `install/compose.yaml`.
5. Run `node --test install/mas-templates.test.mjs` and the whole install suite. Then run
   `docker run --rm -e MAS_CONFIG=… -v <this folder>:/config/templates:ro … mas-cli templates check` against a config
   naming `/config/templates`; it must exit 0.

## A sign-in service this bundle does not run
A homeserver whose MAS is run some other way (an Ansible playbook, for instance) gets these pages the same way by hand.
Copy this folder to the MAS host and bind-mount it read-only into the MAS container. Add to MAS's config:
```yaml
templates:
  path: /the/mounted/folder
```
Then restart MAS and check with `mas-cli templates check`. The refresh rule above applies to that image too.
