#!/usr/bin/env bash
# 010 — the live subtitles' ingest token (CAPTIONS_INGEST_TOKEN, stream-api). A box from before has no such
# key, and an update refuses a .env that lacks a key the release's .env.example names: added empty, which
# is what a new install writes (the route then refuses every POST until the owner sets one).
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
envm_add CAPTIONS_INGEST_TOKEN ""
