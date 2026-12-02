# The forum mirror's media janitor

The one holder of the homeserver admin token the forum mirror needs, to delete a file it copied
from Discord once that file's message is removed (task 78). This file is the setup, for the bundle
and for a bridge run by hand beside its homeserver (a "door" install), and the check of a running
one. `install/ooye-janitor.test.mjs` reads it: the definition below is the one that test pins.

## What it guarantees

- It is its own program (`janitor.js`), its own user (uid 1001, not the bridge's node/1000), its own
  container. It listens on a unix socket only, and takes no address, path or method from anyone:
  `POST / {mxc, uploader}` (a removal) and `GET /status` (read-only).
- It deletes only when, checked by itself: the file is on this server; the uploader is one of the
  bridge's own accounts by its accounts file (never the bot); the homeserver names that same
  uploader; the homeserver's answer lists the file as deleted.
- "notOurs" (a final answer) only when the homeserver names someone else. Anything it cannot read
  or trust (its accounts file, a name it does not hold, no token) is "off" with its reason: nobody
  keeps that as final, and the site tries again.
- At most `BB_JANITOR_HOURLY_MAX` removals an hour (default **30**; 1–1000). Past it: "limited", a
  loud log line, its status says when, the site's Forum card and Doctor row (`discord.janitor`) turn
  amber, and the operator's alert topic gets one push.
- The bridge's container mounts the socket folder only. It never mounts the janitor's folder.

**Its limits, plainly.** Every process in the bridge's container can reach the socket, so a break-in
to the bridge itself can skip the relay's checks and ask for the removal of any file a bridge
account ever uploaded (the linked channels' pictures too), at most the cap an hour, and that shows on
the card and the Doctor and as a push. It cannot: delete a site member's file, the bot's files or
another server's; delete a file whose homeserver uploader is someone else; read the token.

**Tighter, not done yet: the door and relay with a group of their own.** The door (and the relay
inside it) runs in the bridge's first process (`entrypoint.js`), which starts and restarts OOYE as
its child. Both are uid 1000 with the same groups, and a non-root parent cannot start a child without
its own groups, so OOYE's process cannot be kept off the socket inside one container. It takes one
of: (a) the door in a container of its own (the same image, `node door-main.js`, the socket folder
and `group_add` of a socket group; the bridge's container without the socket), which needs the door
to stop depending on the first process's in-memory state (`/tmp/bridge-state` moves to the data
volume) and two containers sharing OOYE's SQLite database read-only; or (b) a root first process
that starts OOYE as 1000:1000 with no extra group and drops itself to a door user with the socket
group. (a) is the cleaner one.

## Files and modes

| What | Where (bundle · hand-run) | Owner | Mode |
|---|---|---|---|
| The janitor's folder | `rendered/ooye-janitor/` · `/matrix/ooye-janitor/` | 1001:1001 | 0700 |
| `accounts.json` | in that folder | 1001 (or root) | 0600 (bundle) · 0400 (hand-run) |
| `media-admin.token` | in that folder | 1001 | 0400 |
| The socket's folder | volume `janitor-socket` · `/matrix/ooye-janitor-socket/` | 1001:1000 | 0750 |
| The socket | `janitor.sock` in it | 1001:1000 | 0660 (set by the janitor) |

- The janitor refuses an `accounts.json` that anyone but its owner may write, or whose owner is
  neither its user nor root, or whose namespace is broader than one prefix on its own server
  (`@<prefix>.*:<server>`), or that carries anything but the bot, the namespace and the server name.
- It refuses a token file not its own or open to anyone else.
- It sets the socket's group itself (it is given the bridge's group, `group_add`), and refuses to run
  if it cannot: it never relies on a folder's setgid bit surviving a volume copy.
- The host user with uid 1001 (if any) could read the token, as uid 1000 can read the bridge's
  files: make 1001 a dedicated system user with no login shell (`useradd --system --no-create-home
  --shell /usr/sbin/nologin --uid 1001 ooye-janitor`) and keep the folder 0700.

## The hand-run setup (a bridge with a door, beside its homeserver)

The definition, in compose form (an Ansible role writes the same: one container each):

```yaml janitor-hand-run
services:
  ooye:
    image: blackbranch/ooye:local
    volumes:
      - /matrix/ooye/config:/config:ro
      - /matrix/ooye/data:/data
      - /matrix/ooye-janitor-socket:/run/janitor
  ooye-janitor:
    image: blackbranch/ooye:local
    init: true
    restart: unless-stopped
    user: "1001:1001"
    group_add: ["1000"]
    command: ["node", "/opt/blackbranch-ooye/janitor.js"]
    environment:
      BB_SYNAPSE_ADMIN_URL: http://synapse:8008
      BB_JANITOR_HOURLY_MAX: "30"
    volumes:
      - /matrix/ooye-janitor:/config:ro
      - /matrix/ooye-janitor-socket:/run/janitor
```

- `BB_SYNAPSE_ADMIN_URL` is Synapse's address on the shared network (never its public name; the
  janitor refuses an address outside the machine).
- Outside the bridge's data folder, on purpose: the nightly archive of `/matrix/ooye/data` must never
  carry the token. Add an explicit exclude too if that backup ever widens.

**A bridge that does not run as 1000:1000.** The numbers above assume the bridge runs as 1000:1000;
when it runs as another user (one install's runs as 999:987), the socket folder's group, `group_add` and
`BB_JANITOR_SOCKET_GROUP` take the bridge's gid (987 there), and the socket folder is then owned 1001:987.

**The bundle** runs the bridge as `BB_BRIDGE_UID` (60793, its own account; 1000 on an install whose bridge was not
moved yet), and the janitor hands its socket and its socket folder to that group; the hand-run setup above is
unchanged.

### Once

1. In the MAS container: `mas-cli manage register-user --yes --no-admin mirrormedia` (no password,
   no email: it cannot sign in anywhere), then `mas-cli manage promote-admin mirrormedia`.
   If `register-user` says the name is taken, **stop** and choose another name (and use it everywhere
   below): never `promote-admin` an account this setup did not just create, because a homeserver that
   takes sign-ups may already have given that name to someone else.
2. The host user and folders as in the table above.
3. `accounts.json`, **derived from the bridge's own registration** (OOYE generates
   `registration.yaml` itself, as JSON): keep exactly three fields, and do it again whenever that
   file changes (an Ansible handler on its checksum).
   `jq '{sender_localpart, namespaces: {users: .namespaces.users}, ooye: {server_name: .ooye.server_name}}' /matrix/ooye/data/registration.yaml`
   (in Ansible: `slurp` it, then the same three fields with `from_json`). Write it 1001, 0400.
4. The token (every task `no_log: true`): `mas-cli manage issue-compatibility-token mirrormedia
   MIRRORMEDIAJANITOR --yes-i-want-to-grant-synapse-admin-privileges`, take the `mct_…` value without
   echoing it, write it to `media-admin.token`, 1001, 0400. Never in the registration, the image, a log
   or the bridge's data.
5. Start the janitor; restart the bridge (it picks the socket up by itself).

### Prove it

- A read-only admin call with the token answers 200:
  `GET http://synapse:8008/_synapse/admin/v2/users/@mirrormedia:<server>` (`/_synapse/admin/v1/users/<id>/admin`
  is NOT served behind MAS: a 404).
- The check, from each side (each line `ok`/`FAIL`, exit 1 on a FAIL):
  - `docker exec <janitor> node /opt/blackbranch-ooye/janitor-check.js janitor`
  - `docker exec <bridge> node /opt/blackbranch-ooye/janitor-check.js bridge`
  - `docker exec -u 65534 <bridge> node /opt/blackbranch-ooye/janitor-check.js outsider`
- The site's Doctor row `discord.janitor` is green, and the Forum card says how many it removed.

### Rotation (a task runnable alone; monthly, from a timer or a role tag)

1. `mas-cli manage kill-sessions mirrormedia`. (Minting again does NOT end the old token.)
2. Mint again under the same device id, write the file, prove it as above.
3. For about three minutes after step 1 Synapse may still accept the old token from its cache, and
   then refuses it; a removal asked in that window waits on the site's list and is tried again. That
   is the rotation, not a failure. The janitor reads the file at each use: no restart.

### Removing the feature

Stop and remove the janitor's container; `mas-cli manage kill-sessions mirrormedia`;
`mas-cli manage demote-admin mirrormedia`; `mas-cli manage lock-user mirrormedia` (`--deactivate` to
end it for good); delete both folders.

## The bundle

The bundle's `compose.yaml` holds the same service (`ooye-janitor`, profile `discord`): its folder is
`rendered/ooye-janitor/` (the render writes `accounts.json`, 1001, 0600, from the same values as the
registration), the socket a named volume. The bundle has no door yet, so the forum mirror is not
available there, nothing writes a token, and the janitor runs idle answering "off".
