#!/usr/bin/env bash
# 009 — the account the Discord bridge runs as (BB_BRIDGE_UID). A box from before ran it as uid 1000 (the
# image's `node`) and its folder is 1000's: it keeps 1000 until `blackbranch up` gives it its own account
# (60793), by the same rule as the three (008). A new install is written with 60793.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
envm_add BB_BRIDGE_UID 1000
