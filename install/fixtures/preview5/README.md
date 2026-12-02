# The published 0.1.0-preview.5, as servers run it

Three files from the release `0.1.0-preview.5` exactly as it is published (its tarball, sha256
`74a17ae0e0b619e50a408945ed1606539d58d869fab76bb431c98afd16755b1d`, the one https://blackbranch.app/releases/beta.json
names): its host command `blackbranch` (= tag `v0.1.0-preview.5`), its verifier `update/release.mjs`, and its
`compose.yaml` as `cut` pinned it. Servers on it update with THIS code, which no later release can change, so
`install/images.test.mjs` drives a whole update from it to this tree's release against a strict stand-in Docker.
Never edit them; a later published release that servers may still run gets its own folder.
