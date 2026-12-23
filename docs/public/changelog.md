# Changelog

What each release changed. Every release is signed and listed, with its checksum, at
<https://blackbranch.app/releases>. Black Branch is in **preview**: every release so far is a preview
on the beta channel.

## 0.1.0-preview.10, 2026-12-22

Past streams play in your site's own player with their chat and what was said, live subtitles come
to the player with a transcriber you can run, you can sell more than one subscription tier, GIFs come
to chat, and the Admin Panel is regrouped and opens on an overview. It is also a security release:
Node 26.15.1 closes a critical flaw in how a server reads JSON, and a server on 0.1.0-preview.9
applies it by itself at its quiet hour, never while you are live.

Security and third-party updates:

- **Node 26.15.1** runs the site, the chat service, the ingest service and the backup tool. It
  closes CVE-2026-143945: malformed JSON sent to a server could crash it or run code on it. Every
  Node 26 before it is affected, the one in 0.1.0-preview.9 included. It also
  carries Node's security fixes of 2026-12-07, among them a crash in its HTTP/2 handling, two
  certificate checks and a key-file read that could hold up a service, with a newer built-in
  networking library and OpenSSL. The Discord bridge, which stays on Node 22, runs Node 22.24.0
  with the same fixes for that line, and its semver package is 7.8.6 (CVE-2026-137201).
- **restic:** the backup image now builds restic 0.20.0 itself with Go 1.27.5, which closes seven
  advisories in the Go that upstream binary was built with.
- **The homeserver:** Synapse 1.167.1 and the sign-in service 1.31.1, their security releases of
  2026-12-17. Synapse's holes are reached from other Matrix servers, so they matter most where you
  switched federation on; the sign-in service's are a script hidden in an app's return address and
  a request another site could make in a signed-in person's name. The sign-in pages now name
  themselves in the browser's tab.
- **Underneath:** Next.js 16.5, React 19.3, the Matrix client library 45.2 and Express 5. Requests
  to Stripe are sent as Stripe's API version `2026-11-18.endive`; it needs nothing from you. The
  database image is pinned by digest to the one your server already runs.

Your first update to this release:

- It is run by 0.1.0-preview.9's own updater, so the "Updating" page and the kept payments are there
  for it. The database changes run by themselves, the overlays in OBS need no refresh, and
  `/opt/blackbranch/.env` gains two empty values, `CAPTIONS_INGEST_TOKEN` for live subtitles and
  `ATPROTO_PRIVATE_JWK` for a stream.place key brought from another server.
- **If you take card payments with a restricted Stripe key, change the key's permissions in Stripe:**
  add **Charges and Refunds: Read** and **Payment Disputes: Read**, and set **Subscriptions** to
  **Write**. Without the first two, refunds and disputes made in Stripe do not reach your site;
  without the third, **Change tier** is refused. The key itself stays the same, so you can do this
  before the update. **Check** on the key's card names a missing Read permission. Stripe tries a
  failed event again for about three days; if a refund or dispute was made and the key stayed as it
  was for longer than that, send its event again from the webhook's page in Stripe.

Past streams:

- **In the site's own player:** a past stream picked from the **VODs** tab or Home's **Latest VODs**
  card plays with no new page. The bar under the video says what plays and unfolds to
  **Chapters**, **Transcript** (search what was said) and **Source** (the same moment on another
  platform). The chat panel gets a **Replay** tab with that stream's chat, following the video, and
  the subtitles can show over the recording. A stream opens where that device left it, and a link
  can carry the moment. You type a stream's chapters in **Admin Panel > Stream > Past streams**.
- **PeerTube** is a new module, off until you set it up in **Admin Panel > Platforms > PeerTube**:
  after each stream the site finds your channel's public and unlisted recordings on your own
  PeerTube, places them on the stream's timeline and plays them from there
  ([platforms/peertube](platforms/peertube.md)).

Live subtitles:

- **A new module,** off until you switch it on in **Admin Panel > Stream > Player**, card **Live
  subtitles**: subtitles from a transcriber you run appear over the live player for viewers who
  press its **CC** button, at each viewer's own delay behind live, in a window a viewer can move,
  resize, restyle and pop out. You choose the language you speak and the ones they are translated
  into, under a spending cap per stream. `transcriber/` holds a small transcriber that works with the
  speech model you choose.
- **After a stream,** what was said is kept, searchable and added to its PeerTube and YouTube
  recordings as a subtitle track. With an AI model on **Subtitle reading text**, an English
  transcript gets a cleaner copy and translations of it, under a cap of their own.

Subscriptions:

- **Tiers:** **Admin Panel > Payments > Tiers** lists the levels you sell, each with its own name,
  Stripe price, badge and perks. A card subscriber moves between them with **Change tier**. An
  install has one tier, **Supporter**, until you add another.
- **Subscriptions from other platforms:** the **Counts as** table on the same page says what each
  Patreon, Twitch, Kick and YouTube level costs, your share of it, and which of your tiers it gives
  once the viewer links the account they pay with. It replaces the **Patreon perks** card, and
  nothing is given until you choose. For Twitch, press **Reconnect Twitch** once.
- **Channels by tier:** who can see a community channel, and who can post in it, can be set to one
  tier and above.
- **One Support button** under the player replaces the points, **Donate** and **Subscribe** buttons.

Alerts and the bot:

- **Voice for alerts:** one voice speaks everything; **Loud voice** and its switch are gone. You
  choose the ElevenLabs models, and **Audio satellite address** plays sound on another computer. A
  paid message that was not spoken, or a paid sound clip nothing could play, is refunded, and so is
  one the audio satellite did not play.
- **The bot on Twitch:** connect the bot's own Twitch account in **Admin Panel > Platforms >
  Twitch**, and it answers in Twitch chat. There is no token to paste.

GIFs:

- **One picker** for emotes, emoji and GIFs: its **Gif** tab searches GIPHY or KLIPY once you paste
  a key in **Admin Panel > Site > Chat**, card **GIF search**. GIFs from Twitch chat are drawn in
  the live chat, and a GIF picked on the site is drawn in the live chat, community rooms and direct
  messages. The **GIFs** card sets who may post them, the gap between two and the rating; each
  viewer has **Show GIFs** and **GIF size** ([platforms/gifs](platforms/gifs.md)).

The Admin Panel and the look:

- **An Overview first:** what the Doctor says **Needs attention**, then every place with its state.
  The places are grouped into **Site**, **Community**, **Moderation**, **Stream**, **Platforms**,
  **Payments**, **Announcements**, **AI** and **System**, one level deep, and every old address
  still opens the place that now holds its cards.
- **Setup guides** show each step's title, links and values to paste, with one link to its guide
  in the docs.
- **One look for every box:** cards, tiles and notices share one fill and edge and sentence-case
  titles, and a **Cards** color you pick reaches every card, its fields and accent text included.

Chat and the player:

- **Twitch copies:** a viewer's message copied to Twitch is sent from their own browser, so Twitch no
  longer hides it; a moderator's or the streamer's still goes from the server.
- **Alternating rows** is a strength from 0 to 12 %. Files dropped on a community room attach to
  the message. A Discord reply to a post the bridge never copied no longer repeats that post's
  link cards. A second tab of the community says "Open in another tab" instead of fighting the
  first over its keys.
- **The player** no longer falls into an error panel when a stream goes live or ends, the video is a
  whole-pixel 16:9, folding it keeps it playing, and a page restored from earlier asks again
  whether you are live.
- **Streamplace links** need no key of your own: a person can link their stream.place account on
  every site with a Streamplace handle set.
- **Signed-out visitors** see your picture and the bot's, not initials.
- **Two new settings:** **Streamer picture** (**Admin Panel > Site > Name and look**) and **Title
  when no platform gives one** (**Admin Panel > Stream > Player**).

Moderation, money and the rest:

- **Mod Panel > Lockdown** is one card: its title row says what is locked and holds **Lock
  everything** and **Lift lockdown**, and each lever is a switch. `/poll` opens the poll window.
- **PayPal:** a payment PayPal holds until a bank payment clears says so to the viewer, and that it
  need not be sent again.
- **Stripe:** each event is read again from Stripe before it counts. A paid Stripe payment that
  matches no account is kept and listed in **Admin Panel > Payments > Payment history** as **Paid,
  no account**, with a **No account** filter; nothing is granted for it.
- **Discord:** a Discord server you link from now on has the bridge's own link previews off, so a
  link shows the site's card once.
- **Sign-in:** people from another Matrix server whose sign-in pages live on another address than
  the server itself can sign in, and a fault on that server shows a line on the sign-in form.
- **Encryption:** **Start fresh** asks for approval on the account page before anything is
  removed, so **Cancel** keeps the recovery key and the message backup; before, the first press
  removed both. An account left without a recovery key is led to **Start fresh**.
- **A forgotten password** is set on the server with `sudo blackbranch user reset-password`, and every
  refused sign-in says why under the button.
- **The word filter** sees through invisible characters, line breaks and full-width letters.
- **Name colors:** **Admin Panel > Site > Chat** says for each platform whose own name color shows.
- **Privacy:** deleting an account also removes the person's poll votes and their name on polls they
  started.
- **Doctor and alerts:** 74 checks, with new groups for what the site sends out (**Deliveries**) and
  for the last stream (**Last stream**). A push to your quiet topic says when something the site
  sends out starts failing, when a chat reader loses its connection while you are live, and when one
  platform goes offline while the stream goes on elsewhere. From this release on, the server alerts
  you when an update is refused before it changes anything, such as for lack of disk space, and the
  Doctor's disk row turns red when a waiting update needs more room than is free.

## 0.1.0-preview.9, 2026-12-02

Home becomes a grid you arrange yourself, payments and alerts come through an update, bans made on a
platform reach your mods, and every piece of the install arrives ready-made and runs under an
account of its own. It is also a security release: Node, the WebSocket library and every third-party
piece are on their current releases, and a server on 0.1.0-preview.5 applies it by itself at its
quiet hour, never while you are live.

0.1.0-preview.6, 0.1.0-preview.7 and 0.1.0-preview.8 were tagged and never released. This release
is those together.

Security and third-party updates:

- **Node 26.13.1** runs the site, the chat service, the ingest service and the backup tool. The
  Node in 0.1.0-preview.5 has a flaw in its built-in networking: one malformed reply from a server
  a service had called could stop that service.
- **The WebSocket library** in the chat and ingest services is 8.23.1. The one in 0.1.0-preview.5
  let a flood of pings from one connection use up the service's memory.
- **Linking stream.place:** a signed-in person who pointed the link at a server of their own could
  make that server answer in a way that used up the site's memory. The site now refuses such an
  answer.
- **The Bluesky and stream.place sign-in** uses a current networking library.
- **No package manager in what runs:** the site's, the chat service's, the ingest service's and the
  Discord bridge's images no longer hold npm, npx, corepack or yarn. Nothing used them once the
  image was built.
- **Operating-system fixes in the images:** every image the project builds takes its distribution's
  security updates as of the build, instead of waiting for the base image's next rebuild.
- **The backup image** no longer holds the database image's start-up helper (gosu), which it never
  ran.
- **Current releases underneath:** Caddy 2.11.9, cloudflared 2026.11.2, restic 0.20.0, Synapse
  1.166.0 and the sign-in service 1.30.0. Your settings carry over unchanged. The sign-in service
  draws its create-account form a new way; someone in the middle of creating an account while the
  update runs starts that page again.
- **The Discord bridge** is Out Of Your Element 3.8.3. The first time someone on your site sends,
  reacts or types in a linked Discord server after the update, the bot sets its own nickname there
  to "a Matrix user"; a nickname you gave it is replaced. Anyone signed in on the bridge's own page
  signs in once more.
- **Fixed in the bridge:** after each start, the first picture, avatar, emoji or sticker the bridge
  copied from Discord failed, and kept failing until the next restart. Linking a server that has an
  icon in **Admin Panel > Site > Discord** could fail for that reason.

Install and updates: your server downloads every piece and builds nothing, and an update no longer
loses a payment or an alert.

- **Ready-made images:** the site, the chat and ingest services, the backup tool and the Discord
  bridge each arrive as an image pinned by digest. The site, the chat service and the ingest
  service run under an account of their own (number 60790) and the Discord bridge under another
  (60793), which no login account has. A server installed earlier moves them at its next update or
  with `sudo blackbranch up`.
- **The installer** stops, before it installs anything, on a systemd older than 244 or a Docker
  that runs rootless or remaps user namespaces. Its checksum and signature are also on the public
  repository's GitHub release, a second place to compare against.
- **While an update runs,** visitors see an "Updating — back in a moment" page that tries again by
  itself. Payments that arrive meanwhile (Stripe, PayPal, Ko-fi, Patreon and the platforms' paid
  chat events) are kept on the server and added once each when the update has finished, whether it
  succeeded or went back; **Admin Panel > Updates** and `sudo blackbranch status` say how many
  arrived.
- **Safer updates:** an update checks for disk room from the sizes the release states, and stops
  without changing anything if an image cannot be downloaded. `sudo blackbranch update --reconcile`
  finishes an update that was cut off, and after a power loss the server keeps trying it until the
  site is back. An update and `sudo blackbranch up` never run side by side, and `update --check`
  and `--dry-run` only look ([operate.md](operate.md#updates-and-rollback)).
- **Your first update to this release** is run by 0.1.0-preview.5's own updater, so the "Updating"
  page and the kept payments start with the update after it: during this one, visitors get an error
  page, payments are not kept for later (the services that retry send them again), and an overlay
  reloaded meanwhile does not come back by itself. Update when you are not live. Afterwards, run
  `sudo blackbranch up` once to move the services to their own account, refresh each alert browser
  source in OBS once (its **Properties**, **Refresh cache of current page**), and look at
  **Admin Panel > Payments > Payment history**.

Alerts:

- **An alert during a reconnect:** an alert that fires while an alert source is reconnecting, after
  a restart or an update, is handed to every alert source that connects within 15 seconds, and each
  source shows it once, even after a reload. An overlay reloaded during an update stays blank and
  comes back by itself.
- **Known gaps:** an alert source still running the page it loaded before this update gets no held
  alerts until it is refreshed once; after a reconnect, the voice can start a few seconds before
  the card appears.

Home and tabs:

- **Home is one grid of cards,** from one to four columns, that glide to their new places when the
  room changes. Your own card (or the sign-in card) is one of them, folded by section, and shows
  under the live player too; its button reads **Edit profile** and opens the editor in place.
- **Edit layout** moves, resizes, hides and brings back cards, kept per account and per kind of
  device, and admins can **Use for everyone**. Two new cards: **Highlights** (the latest pinned chat
  lines) and **Here now**.
- **Tabs:** any two side-panel tabs sit side by side (a tab's menu, **Open beside**), and tabs move
  between the row under the player and the chat column. Each direct message keeps a tab at the top
  of the live chat. The **Matrix** tab is now **Community**, and the avatar menu's **Chat
  appearance** is now **Settings**.

Settings:

- **American spelling:** every label is spelled the American way (**Colors**, **Mention color**…),
  and the search finds either spelling.
- **New:** Settings > Text > **Pages** and **Windows & menus**; Settings > Colors > **Cards** and
  **Windows** (with **Sliding window padding** and **Dim the chat behind sliding windows**);
  Settings > Site & bars > Player > **Picture in picture**; and **Storage on this device**, which
  keeps pictures on the device.
- **On a phone:** **Community text** starts at 16 px and the home-screen app starts edge to edge.

Three new modules:

- **Notifications** (on by default): each signed-in person turns on notifications for their own
  phone or computer (profile card > **Notifications**) for the stream going live, an announcement,
  a direct message, a mention and, for mods, a new report, with quiet hours and their own ntfy
  address. Nobody gets one without pressing the button.
- **Go-live announcements:** a line posted in a community room when you go live, under your own
  account (**Use my account**) or a separate one. Set it up in **Admin Panel > Utility >
  Announcements** and run it from the Stream tab's **Announcement** card
  ([platforms/announce](platforms/announce.md)).
- **Webhooks** (**Admin Panel > Utility > Webhooks**): money alerts, the stream's start and end and
  the timer's moments, sent as signed requests to your own addresses, with a test and a delivery
  log. Follows, raids and chat commands have no event
  yet.

The Stream tab:

- **Stream info** sends a title, category and tags to every platform, and YouTube's description,
  thumbnail and schedule. Your own Twitch and Kick links ask one more permission for it.

Moderation:

- **Finding the person:** a name typed in **Bans**, **Purge messages** or `/ban` finds the person by
  account name, display name or platform name; when several fit, each is a button and nothing
  happens until you pick. One result box says what was done, to whom, and each platform's answer in
  words.
- **Bans made on a platform:** a ban, timeout or removal made on Twitch, Kick or YouTube is recorded
  in **Mod history** and on the person's card, and a ban is offered to mods above the chat box with
  **Ban everywhere** and **Dismiss** (folded behind **Show all** when there are many). The site's
  own actions coming back from a platform are not recorded twice.
- **Purges and refusals:** a Kick purge removes 50 messages a press, with **Remove the rest**. When
  Twitch or Kick refuses a mod who is not a mod there, the site tries once more as the streamer.
- **Admins:** merging two identities is an admin's action, and an admin can give a person a
  nickname that only admins see.
- **Known gaps:** a ban, timeout or unban made on the site is not sent to YouTube yet (its result
  says "YouTube: could not (missing scope)"); ban on YouTube itself. Bans made on a platform were
  tested against stand-ins that answer as each platform does, not yet on a live stream of each, and
  Twitch says nothing when a ban is lifted there, so "Twitch: banned there" can stay on a card.

Community and Discord:

- **Admin Panel > Site > Community** offers encryption for any new channel, and its **Made outside
  the site** card lists bans and rooms made by hand, with **Keep** or **Unban**, **Adopt** or
  **Leave out**.
- **In a channel:** **Search this room**, and **Find a channel** narrows the channel list. An open
  forum post works like a room: pictures, emotes, reactions, replies, edits, and votes on comments.
- **Admin Panel > Site > Discord** is the one Discord place, the bridge's own settings included.
  With the bridge on another machine than your site, **5. Forum** mirrors one site forum with a
  Discord forum channel both ways, a mod can pause it in **Mod Panel > Lockdown**, and viewers can
  **Link Discord** so a site ban covers their Discord account in your rooms
  ([platforms/discord](platforms/discord.md)).
- **Known gap:** your site's updates bring the bundle's own bridge with them, but not a bridge on
  another machine. Update that one with your site: while it is older, the Forum card shows **Bridge
  update needed**, and a deleted account's copies that the bridge would have to search for wait.

Accounts and sign-in:

- **Continue with Twitch** works. A person adds or removes Twitch, Google, Discord or your own
  sign-in server on the account they already have (profile card > **Devices & Security > Ways to
  sign in**), and the sign-in service's new-account page offers to sign in to an existing account
  instead. The sign-in page has its own **Create account** button.
- **Delete my account** also removes the account's ways to sign in, and clears the person's platform
  name and id from the records of bans made on a platform. It also looks for the account's copies
  on Discord from sends that failed or were cut off, removes one only when it is shown to be the
  person's own, and lists an unclear one for an admin to decide.
- **Privacy policy:** the Terms & Privacy page says what deleting an account does to the forum's
  copies on Discord, and what can remain there.
- **Linking errors** are written sentences ("Could not link account: canceled.").

Money:

- **Patreon:** once you set up a Patreon client (off until then), patrons can **Link Patreon** in
  their Linked accounts: their pledges are credited to them, and the **Patreon perks** card in
  **Admin Panel > Payments > Connections** lets a tier give **Supporter**. A new pledge counts once
  Patreon says its first charge is paid, and a refund of that charge is taken back
  ([platforms/donations](platforms/donations.md)).
- **Payment history** (**Admin Panel > Payments**) lists a recorded payment the support bar has not
  taken yet under **Owed to the support bar** and keeps sending it; a refused one has **Send again**
  and **Settled by hand**.
- **Points and store** (**Admin Panel > Payments**) shows the points in circulation, every member's
  balance and what the store sold. Nothing on the site adds up what one person has paid over time
  any more.
- **Tipping:** the tip form has **Hide my username styling**, and a refused PayPal payment tells the
  viewer they were not charged.

The timer and stickers:

- **A funded night** ignores the pause scene and keeps its end time through a dropped stream or a
  restart: a restart always loads the clock's newest time, and a failed save is tried again until
  it lands. What a payment adds is unchanged.
- **Stickers:** a sticker boost is never charged for growth the sticker cannot get, a boosted
  sticker always fits the chat, and its size counts only the boosts that stand: after a refused
  boost is refunded, it goes back to its true size on screen at once.
- **Labels:** the timer's controls read **Add or remove time**, **Starting length** and **Longest
  it can run**, and the night has its own **Fund the Night** card.

The Admin Panel:

- **One shape:** every row is a name and its control, with one **Save** per card and a state label
  such as **Waiting for a restart** or **Applied**. A value the server sets is listed, locked, at
  the bottom of its card. The panels no longer explain themselves on screen; the docs do.
- **Finding things:** the search lists the matching settings and marks the one you pick, every
  place, card and setting has its own address (`/admin?at=…`), and the panel reopens where you left
  it.
- **Renamed:** the TTS card **ElevenLabs**, **Rate ($ an hour)**, **Starts at (seconds left)**,
  **Skip paying supporters** and **Leaderboard on Home**.
- **Doctor:** 64 checks, with a new row, **Docker: its usual root setup**. A fix line that names a
  place in the Admin Panel has an **Open it** button.

## 0.1.0-preview.5, 2026-11-07

Your community's rooms run from the Admin Panel, Discord comes with the install, people can sign in
with an account they already have, and the fixes from two weeks of streams on the reference site.

Community management in the Admin Panel: the server keeps the community's rooms the way the panel
sets them, with no Matrix app needed.

- **Community page:** Admin Panel > Site > Community makes, renames, orders, moves and archives
  channels and categories. Each channel says in plain sentences who can see it and who can post in
  it, and how long it keeps messages. Encryption is offered when a channel that not everyone can see
  is made, with its costs listed first, and never changes afterwards. The roles (Admin, Staff, Mod,
  Bot, Supporter, Member, Timed out) take your own names and colors. **Last applied** shows what the
  server did, with **Check now** and **Apply now**.
- **Banner:** the Community page's **Banner** card takes a wide picture (PNG, JPEG or WebP, up to
  2 MB) that heads the channel list with the community's name over it, as a Discord server banner
  does. The server puts it on the community's space, so every app sees it; the community's icon
  stays as it is.
- **Staff:** a role between Admin and Mod, given on Site > Moderators. Staff moderate and edit
  channels; roles, who can see, how long messages are kept and encryption stay with admins.
- **The server keeps the rooms:** every 10 minutes and right after a change, as the install's own
  community account (never yours), it makes missing channels, gives each person the role they hold
  on the site in every room, invites people into the channels their role or support opens and
  removes them when they lose it, and turns site bans into room bans (a timeout makes the person
  read-only until it ends). A room ban made by hand is never lifted. A change made in Element is put
  back unless **Keep changes made in Element** (Site > Site, card Channels) is on; then it is only
  listed. A new install has this on; an updated install keeps it off until
  `sudo blackbranch community on`. `sudo blackbranch community reconcile --mode report` lists what it
  would change and changes nothing.
- **Bridge accounts:** a chat bridge's bot listed on Site > Community keeps its power and is never
  removed. A room's own claim to be bridged grants nothing.
- **Message retention:** one install setting, **Longest a channel keeps messages** (365 days by
  default, 0 for no limit, on Site > Site, card Channels). Every channel carries its own time up to
  it, and the chat server follows it at its next start.
- **Doctor:** four rows for the community: its account answers, its rooms are as the Community page
  sets them (amber when something was put back, left as it is or could not be looked after; red when
  a run failed), they were checked in the last 30 minutes, and the server keeps messages as long as
  the cap says. A failed run alerts once, and once more when a run works again.
- **Known gaps:** a change made in Element is not taken into the panel yet; a supporter enters a
  supporters' channel by accepting the community account's invite; a ban given while a run is going
  reaches the rooms on the next run, at most 10 minutes later.

Discord: the install comes with a Discord bridge, Out Of Your Element (OOYE), off until you set it
up. The page is [platforms/discord](platforms/discord.md).

- **Admin Panel > Site > Discord**, four steps: **The bot** (your own Discord application, its three
  privileged intents and its token, kept by the server and never shown again), **Import the Discord
  server** (categories, text and announcement channels and roles proposed from the server, with who
  can see and post read from Discord's permissions, never wider; forum and voice channels stay on
  Discord), **Link the Discord server** and **Links** (each room and its Discord channel).
- **On the server:** `sudo blackbranch discord on` builds and starts the bridge once the token is
  saved; `off` stops it. It never holds up an update. The bridge's page password is set for you, so
  nobody can add your bot to their own server through it.
- **The community account and the bridge** never fight: the bridge's bot is seated in the space and
  every linked room, and its Discord people are left alone. Nobody can sign up with a bridge name.
- **Doctor:** two rows, **Discord bridge** and **Discord bot sees the server**.
- **Known gaps:** a thread reply reaches Discord as a plain reply, stickers as a link, Discord files
  over 5 MB arrive as links; Discord bans are not carried; the bridge's own database is not in the
  backups yet; the panel's Bot and Import steps are tested against a stand-in Discord. The bridge
  itself carries the project's own Discord server, both ways, since 7 November.

Sign-in providers: people can sign in with an account they already have.

- **Admin Panel > Site > Site, card Sign-in providers:** Google, Discord, Twitch and one OpenID
  Connect server of your own (Authentik, Keycloak, Zitadel…), each a switch, its client id and
  secret, and the redirect URL to paste at the provider. Each one switched on is a "Continue with …"
  button on the sign-in page; saving re-renders the sign-in service ([operate.md](operate.md#sign-in-with-google-discord-twitch-or-your-own-server)).
- A user name a provider offers is only suggested, never forced onto an existing account; a Google
  name is never offered as a display name. With **Let people make accounts** off, a provider makes no
  new account. Switched off, a provider's button goes and its people keep their link for when it
  comes back; your own server's links belong to its address, so a different server starts with none.
- **Doctor:** one row per provider: offered by the sign-in service, and the provider answers (57 checks).

Mail: an install can send the sign-in service's mail.

- **Admin Panel > Site > Site, card Mail** (or `MAIL_SMTP_*` and `MAIL_FROM` in `.env`): with a mail
  server set, the sign-in page offers "Forgot password?" and a new account confirms its address by
  mail. Without one (a new install) nothing is sent and a password is reset on the server, as before.
  `sudo blackbranch mail test <address>` sends one message, and the Doctor has a **Mail** row. The
  site itself sends no email.

Accounts:

- **More than one admin:** Admin Panel > Site > Moderators, card **Admins**, with **Make admin** and
  **Remove admin**; the last admin can be neither removed nor deleted. On the server:
  `sudo blackbranch user admin <name> on|off`. Each change is in the mod log.
- **Signing out** also ends the session at the sign-in service, and the browser's encryption store is
  wiped only once the server has confirmed it. A burst of refused sessions alerts the operator once,
  naming no one.
- **Sign-in from another server** refuses this site's own server and says to use the main button.
- **A closed sign-up:** a first sign-in refused by lockdown says "New accounts are paused on this
  site right now."
- **A deleted account** whose Matrix account could not be removed is tried again every hour, with a
  Doctor row.

Moderation:

- **Ban and delete messages:** the ban step has **Delete message history**: Don't delete any (the
  default), Previous hour or Previous 7 days of the person's community messages (direct messages are
  never touched), and one Mod history row, "History deleted". **Also remove their recent messages**
  (on by default) takes their site chat from the last 24 hours, up to 250 messages. A ban takes the
  clicked line off at once; Undo lifts the ban, and removed messages stay removed.
- **Who lifts a ban:** a permanent ban placed by an admin needs an admin to lift or change it, and one
  placed by Staff needs Staff or an admin. The refusal names who placed it.
- **A new report** sends one quiet alert to the site's alert topics ("1 new report — Mod Panel ›
  Reports", with no name or reason), at most every 15 minutes, and **Reports** shows how many wait.
- **Mod history** also records identities merged, a report resolved, a held message allowed and
  history deleted.
- **A ban follows the person** across their linked platform accounts and through a merge; linking
  an account never lifts a platform-only ban.
- **Platform commands** (the pronoun commands) work from every platform. The word list no longer
  matches ordinary words through a wrong plural ending.

Chat:

- **Sending:** a retried line is never posted twice, and a message that spends points is never charged
  twice.
- **Settings > Colors > Mentions & highlights:** **Mention color** and **Highlight color** are two
  separate settings.
- **Admin Panel > Site > Auto-pin:** the crowd auto-pin's numbers (upvotes to pin, how that grows with
  the crowd, the most ever needed, minutes pinned) are yours to set; it never replaces a mod's pin.
- **The tab icon** has a small red dot while the stream is live.
- **The user card** has **Hide messages** and **Report** in a row under the name, away from the close
  button.
- **A tip under a typed name** shows as a plain card, with no account's picture, badges or color; the
  payer stays on the money record.

The player:

- **Each platform's live state:** a source whose platform is offline leaves the player, and the card
  says "Live on <platform>." or "The stream has ended." A YouTube stream that is only scheduled is
  never read as live. Admins see each platform's live detection on the Stream tab's readers, and the
  Doctor has a **Live detection** row.
- **Kick** can play in the site's player, as an embed with its own switch.
- **Streamplace:** a dropped picture reconnects by itself, a busy relay says "The stream is busy" and
  tries again, and compatibility mode shows the end of a stream. **Smoother playback (adds delay)**,
  under Settings > Site & bars > Player, is off by default. Fullscreen works on Safari.

The community client:

- **A message that did not send** stays in place with **Not sent · Retry · Delete**, and "Reconnecting
  to the community…" shows when the connection is lost for more than 10 seconds.
- **Cozy** (the default layout) puts the picture beside the message, as Discord does; **Compact**
  keeps it in the name line.
- **Long-press** on a phone opens one sheet with quick reactions and every action; holding a reaction
  shows who reacted.
- **Attachments** wait above the composer (up to 10) and go with your text as the caption. Video and
  audio play in place, a failed upload says why, and a file sent in a thread stays in the thread.
- **Reply quotes** load an original that is not on screen and jump to it when tapped.
- **Polls** started in other Matrix apps show as a card; voting is in a Matrix app for now.
- **Unread channels** show a number on mentions and a dot otherwise, by default.
- **Verification:** another person's request opens a prompt with their user id beside their name.
  Making a new recovery key keeps your message backup.
- **Layout:** the message you are reading keeps its place when the panel is resized. Home reflows
  with its pane, and Active threads lead with the newest. Avatars use one size scale, with the
  platform ring centered. People bridged from Discord keep the Discord mark. A tap on an emote shows
  its name.

Direct messages:

- **One conversation per person**, listed with the last line; earlier rooms with the same person fold
  into it. A conversation is made on the first message, a partner who left is invited back, and
  typing shows. `/dm` finds people by user name or display name.

On a phone:

- **Settings > Site & bars > On a phone:** **Community text** (same as chat, or 16 px) and **Edge to
  edge**; **Return key** (sends, or new line) is under Settings > Community > Composer. Defaults are as
  before.
- The tab strip shows part of a tab that does not fit instead of hiding it. One first-run prompt shows
  at a time, and the "use a Matrix app" banner is gone.
- **Faster:** name glows no longer repaint the page, and a chat reconnect fetches only what changed.

Money:

- **Gifts:** a gift to someone already paying monthly starts when their paid month ends. A refund or
  dispute ends a gift at once; a failed refund or a won dispute gives it back; a partial refund of a
  community gift ends only what it covers. A gift is credited in the currency it was paid in.
- **Subscriptions:** one checkout per viewer, so two open tabs cannot bill twice. The first month is
  credited from its paid invoice. Stripe's last failed retry ends the subscription here too. On a
  PayPal-only site a subscriber sees "Subscribed" under the player.
- **Switching Stripe or PayPal off** asks first, with the number of subscribers and what to cancel at
  the provider.
- **Amounts** are written one way, whatever the viewer's browser language.
- **Stripe's customer portal** not yet saved is named by the Stripe Check and the Doctor.

Install and operate:

- **Updates:** the site stops cleanly while it is busy, so an update no longer waits for a forced stop.
- **Security:** the web framework and a server library updated for open advisories; requests to
  Streamplace servers refuse private addresses.

## 0.1.0-preview.4, 2026-10-22

The Admin Panel's second pass, the chat and money fixes from the first weeks of real use, and the
release behind the direct-mode (Let's Encrypt) install proof.

- **Admin Panel:** the status strip is gone. Site > Site holds Streamer, Site, Legal, Community
  (federation and "Let people make accounts"), Sign-in from other servers, Alerts to your phone,
  Running the site and Backups, with a read-only "Install values" card and the community room ids.
  The AI pages have Simple and Advanced views. Platform ids (the Twitch broadcaster id, the Kick user
  id, the Streamplace DID) are found from the channel or handle, never typed. Player is one switch
  per source; points prices are edited as prices, apart from earn rates; there is no Modules tab (each
  switch heads its own page); the OBS page lists every overlay address beside its settings; support
  tickets have a Forward to Black Branch card in place (sending them arrives in a later release); Leaderboard settings and an Emotes page exist; the Updates
  page shows the feed's release notes; the Doctor's header is three lines.
- **Setup pages:** OBS setup left the wizard. Every page links its guide on blackbranch.app. Each
  pasted value has a Check button. Streamplace asks for the handle only. Ko-fi, Patreon and Streamlabs
  are donation pages, each optional.
- **Chat:** a platform's refusal reaches the sender in the platform's own words, while a network or
  server failure stays silent. A chat connection that has gone quiet is dropped and reopened after 90
  seconds. The help desk's greeting brings the chat on screen on a phone. The compact tab bar hides
  while a chat window is open. A moderator's message menu reaches poll cards and highlighted messages.
  A tip card keeps the name the tipper typed. The help desk's facts follow the module switches, and
  it knows that voting exists.
- **Money:** a message written in another script is no longer posted twice. A YouTube gift of ten
  memberships counts ten; Super Chat, Super Sticker and membership events are each paid once. A card
  with no author can be pinned. A card subscription bought while a gifted one is running starts
  billing when the gift ends; a Stripe subscription set to cancel reads as "renewal off"; a trial is
  not a payment, and a trial that ends unpaid never entitles.
- **Sign-in:** an account on the site's own homeserver always refreshes its session through the
  site's own client, so a stale record can no longer sign it out every few minutes.
- **Install and operate:** the community rooms are checked at every start, boot and restore. The
  Forums reader account is made at install. The settings that apply only at a restart are listed from
  the schema by `blackbranch help` and `blackbranch status`. The server alerts its operator (an ntfy
  topic or an email command) when a backup or restore check fails, an update goes back, the disk runs
  low, or a certificate is near expiry. A chat reader switched off reports it at once. The one-line
  install is `curl -fsSL https://blackbranch.app/install.sh | sudo bash`. A site that sells its
  subscription through PayPal only shows the Subscribe button.

## 0.1.0-preview.3, 2026-10-21

The first release that makes the promised features work on a new install, and the first one most
installs receive as an update.

- **Subscriptions:** the Supporter subscription can be sold through Stripe (set its price in Admin
  Panel → Payments → Connections → Stripe) and through PayPal (a monthly billing plan in
  **Subscription plans**). The price and currency shown on the site come from Stripe or PayPal, and a
  gift costs what the subscription costs. A viewer who pays through both is warned before paying twice.
- **Spoken alerts:** text-to-speech has its own switch and voices in Admin Panel → Utility → TTS, and
  the Doctor checks that the key and a voice are set.
- **Overlays:** four OBS browser sources for any install (alerts, support bar, support meter and a
  "support the stream" reminder), listed with their addresses in Admin Panel → Utility → Overlays.
- **YouTube:** the chat reader runs inside the install (the chat image carries its own browser), and a
  reader that fails to start shows in the Doctor, in `status` and on the Stream tab.
- **Kick:** the chatroom and channel ids can be set by hand when Kick's protection blocks the lookup;
  a refused copy to Kick is explained to the viewer.
- **Forums:** setup makes a `#forum` room. News and its tab stay hidden until a feed has items.
- **Setup pages:** a time zone list, an icon upload, a Check button for each pasted value, the
  streamer's display name, a donate link, and Ko-fi, Patreon and Streamlabs as separate choices. OBS
  setup moved to the Admin Panel.
- **Install and updates:** Docker Compose 2.20 or newer and an IPv4 route to the image registry are
  checked before anything changes; Docker's own failures end in a reason and the next step; commands
  in hints print `sudo`; a tunnel-mode site can move to a new server with `--moving`; an update's
  front-door check asks the server itself, so a home router does not roll it back; a release rolled
  back only because a chat reader failed is tried again on the next nights, three times in all.
- **Moderation:** a ban stops a chatter's platform lines at once; the account-age lever never holds a
  platform it cannot check, and says which; a ban of something that is not an account is refused in
  words.
- **Security:** a review of the payment and subscription paths (paid-for access only, one subscribe at
  a time, a price floor that fails closed), the chat service's health address bound to the server
  itself, and a voice id sent as one encoded part of the address.

## 0.1.0-preview.2, 2026-10-21

Security and correctness fixes found by code scanning; nothing changes in how the site looks or is set up.

- Overlays: values arriving over the live socket reach the poll and sticker pages as plain text, and
  only `https:` addresses are used as images.
- Twitch: a chat-event reconnect is followed only to Twitch's own address.
- Sign-in: the bearer token is read in time proportional to its length.
- Emotes are recognized by the address's host, not by a part of the address.
- Chat: a YouTube link is unwrapped only from YouTube's own redirect; scraped link previews decode
  their text in one pass and check a post id where the address is built.
- The HTML sanitizer is updated to 2.18.1 (three advisories fixed).

## 0.1.0-preview.1, 2026-10-20

The first signed release: the install bundle, the setup pages, the prebuilt site image, signed
self-updates with automatic rollback, nightly backups with a weekly restore test, and the doctor.
