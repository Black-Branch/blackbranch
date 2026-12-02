#!/usr/bin/env bash
# 008 — the account stream-api, stream-ingest and the site run as (BB_APP_UID). A box from before ran
# them as uid 1000 (the images' `node`) and its folders are 1000's: it keeps 1000 until `blackbranch
# up` moves them to their own account (60790) — at its next update by an updater that can put them
# back, or when the owner runs `sudo blackbranch up`. A new install is written with 60790.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
envm_add BB_APP_UID 1000
