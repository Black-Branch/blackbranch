#!/usr/bin/env bash
# 011 — the stream.place client key (ATPROTO_PRIVATE_JWK, the site), empty as a new install writes it: the
# site then derives its own from TOKEN_ENC_KEY. Only a server that brings its own key sets it.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
envm_add ATPROTO_PRIVATE_JWK ""
