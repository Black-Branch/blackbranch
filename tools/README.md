# tools/

The repository's own checks, generators and release tool. Run each from the repository root.

| File | What it is |
|---|---|
| `check-orphans.mjs` | The dead-export gate for `stream-api/` and `stream-ingest/`: an export nothing imports fails `npm run check:all`. |
| `check-owner-literals.mjs` | The literal gate: no private-network address, home folder, personal email address or live key in the code; `--tree <dir>` holds a whole tree at zero. |
| `literals.json` | The literal gate's configuration: the patterns it looks for, and every exclusion with its reason. |
| `owner-literals.baseline.json` | The literal gate's per-file counts, which may only go down. |
| `check-owner-seam.mjs` | The plugin-seam gate: each package reaches an optional plugin folder through one file only, so it builds and runs without one. |
| `check-env-names.mjs` | The environment-name gate: a package's code reads only names an install can set (the settings schema, `install/compose.yaml`, `install/.env.example`) or names on its own short list, each with why. Part of `check:instance-schema`. |
| `gen-instance-schema.mjs` | Writes each package's generated copies of the shared lists in `config/` (the settings schema, the doctor's checks, the AI adapter); `--check` fails when a copy differs. |
| `gen-platform-docs.mjs` | Writes `docs/public/platforms/*.md` from the setup lists in `config/`; `--check` fails when a page differs. |
| `check-migration-commit.mjs` | Fails when anything follows a migration's own `COMMIT`. |
| `check-migration-numbers.mjs` | Fails on two migrations with one number, a missing number, a name the runner would skip, or a Doctor `SCHEMA_VERSION` that is not the highest. |
| `release.mjs` | Cuts a signed release: the source tarball, the signed feed and the one-line installer; signs the same release again (`resign`) before its feed expires. |
| `release-check.mjs` | The pre-release check: what a release ships (lockfiles, pins, alerts; then inside each built image: packages, Node, a Grype scan, behaviour tests) checked for one commit; `release.mjs cut` and `public-update.sh` refuse without its pass. Verdicts in `release-check-lib.mjs`, exceptions in `release-check-exceptions.json`, in-image scripts `release-check-*.cjs`. |
| `secrets-scan.sh` | Scans a directory for secrets with gitleaks, pinned by version and checksum. |
| `tmp-guard.mjs` | Runs a test suite in a temp folder of its own and removes it however the run ends; anything left in it fails the run, named. Every package's `npm test` goes through it. |
| `public-suites.sh` | Runs every package's test suite the way CI does, with no production database in reach. |
| `install-shards.mjs` | Splits the install suite's test files into shards of about equal run time (`public-suites.sh install:<n>/<of>`); every file is in exactly one. |
