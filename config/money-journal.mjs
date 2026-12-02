// The money journal (task 79): money that arrives while an install updates is kept, once.
//
// While an update runs, the front door is closed ($BB_HOME/door/closed, install/blackbranch). Whatever
// a service writes to its database in that window is erased if the update goes back (the snapshot made
// before it is restored). So, while the door is closed BY AN UPDATER WHOSE RELEASE CAN REPLAY (the
// marker below), every money ingress — after its own check of the sender (signature, secret, source) —
// writes nothing to the ledger, fires no alert and moves no bar: it appends the verified event as ONE
// line to a file outside every database and volume the rollback restores, flushes it to disk (fsync),
// and only then answers the sender "ok". After the door opens, the release that runs (the new one, or
// the one the update went back to) applies each line through its NORMAL path, once: the ledger's own
// durable dedup on the provider's event id makes a second apply a no-op.
//
// Do not import this file from a package: each carries a GENERATED, byte-identical copy
// (`node tools/gen-instance-schema.mjs`; `check:instance-schema` fails when one drifts):
//   stream-api/moneyJournal.generated.js     (CommonJS)
//   web/app/lib/moneyJournal.generated.mjs   (ESM)
// So this file imports NOTHING and exports ONE name; the file system is handed in (`fs`, `path`: the
// node modules) by the caller.
//
// ── The contract between releases (with install/blackbranch: door/closed, door/key, the header) ──
//   door/journal        written by an updater whose release replays lines; one `reads=<v>` line per
//                       line format that release applies. No marker = nothing is held (an updater
//                       that cannot replay — 0.1.0-preview.5 and every release before this one — gets
//                       the behavior it was built with: every webhook answered 503 by the door).
//   money-journal/<writer>/journal.jsonl   the lines (mode 600), one JSON object per line
//   money-journal/<writer>/applied.jsonl   the ids applied so far
//   money-status/<writer>/status.json      the counts `blackbranch status` and the Admin Panel show, in a
//                                          folder of their own: a reader of counts is never given lines
// A line is `{"v":1,"id":…,"ingress":…,"key":…,"at":…,"fields":{…}}`:
//   v        the line format. A release applies only the formats in READS; a line in another format
//            is KEPT (never dropped, never applied), counted as waiting and shown — a later release
//            that reads it applies it. A release writes a format the marker says the updater's
//            release reads (writeFormat), so the release an update goes back to can always read it.
//   id       this line's own id (marks it applied)
//   ingress  which door it came in by (kofi, patreon, streamlabs, alert, stripe, paypal)
//   key      the provider's own event id, namespaced by ingress ('' when the event carries none);
//            two lines with one key are the same event (a redelivery), applied once
//   at       when it was kept (ISO)
//   fields   the event's raw verified fields, as the ingress's normal path takes them. There is no
//            single "amount" field (money.md): Patreon sends cents, Ko-fi a decimal string, …
// Each line is written as "\n" + JSON + "\n": a line torn by a power cut mid-write (never answered
// "ok", so its sender sends it again) cannot run into the line after it, and is counted as torn.

export const MONEY_JOURNAL = {
  /** The line format this release writes by default, and every format it applies. */
  V: 1,
  READS: [1],
  /** The marker's name in the door folder. */
  MARKER: "journal",
  /** The replay looks for lines this often (ms) while the door is open. */
  PASS_MS: 5000,
  /** Between two applied lines that each fired (or may fire) a celebration: thirty kept events never
   *  ring in one second (the overlay shows one alert at a time, about 7 s each). */
  SPACING_MS: 2500,
  /** The ingresses whose normal path dedups durably on a line's key (the provider's own id): Ko-fi's
   *  transaction id, Patreon's pledge chain and inbox key, Streamlabs' _id, the reader's eventId, the
   *  spendId of web's credit — each in the ledger's unique event_id — and Stripe's and PayPal's own
   *  record keys. Applying such a line twice is a no-op. A line of any of these with an EMPTY key has no
   *  such dedup (the live path is fail-open there). */
  DEDUP_DURABLE: ["kofi", "patreon", "streamlabs", "alert", "chatevent", "stripe", "paypal"],

  /** The file names inside a writer's folder. */
  FILES: { lines: "journal.jsonl", applied: "applied.jsonl", status: "status.json" },

  /** The formats the door's marker says the updater's release reads, or null when there is no marker
   *  (or no door folder at all — an install that is not a bundle, like the site Black Branch was cut
   *  from: the hold is then never on). */
  markerReads({ fs, path, doorDir }) {
    if (!doorDir) return null;
    let text;
    try { text = fs.readFileSync(path.join(doorDir, MONEY_JOURNAL.MARKER), "utf8"); } catch { return null; }
    const reads = [];
    for (const m of String(text).matchAll(/^reads=([0-9]{1,4})\s*$/gm)) reads.push(Number(m[1]));
    return reads.length ? reads : null;
  },

  /** The format to write a line in now: the newest this release knows that the updater's release
   *  reads, or null when nothing may be held (the door is open, no marker, no common format). */
  writeFormat({ fs, path, doorDir }) {
    if (!doorDir) return null;
    try { if (!fs.existsSync(path.join(doorDir, "closed"))) return null; } catch { return null; }
    const reads = MONEY_JOURNAL.markerReads({ fs, path, doorDir });
    if (!reads) return null;
    const both = MONEY_JOURNAL.READS.filter((v) => reads.includes(v));
    return both.length ? Math.max(...both) : null;
  },

  /** Is the front door closed right now (the replay waits until it is open)? */
  doorClosed({ fs, path, doorDir }) {
    if (!doorDir) return false;
    try { return fs.existsSync(path.join(doorDir, "closed")); } catch { return true; }
  },

  /** A new line's id: unique within one writer's journal (time + randomness). */
  newId(now) {
    return `${now.toString(36)}-${Math.floor(Math.random() * 2 ** 48).toString(36)}`;
  },

  /** Write `text` to `file` whole and flush it to disk; the folder too when the file is new (so a
   *  power cut cannot lose the file's name after its bytes were flushed). Throws on any failure: the
   *  caller then answers the sender an error, never "ok". */
  durableAppend({ fs, path, file, text, mode = 0o600 }) {
    const isNew = !fs.existsSync(file);
    const fd = fs.openSync(file, "a", mode);
    try {
      const buf = Buffer.from(text, "utf8");
      let off = 0;
      while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (isNew) {
      const dfd = fs.openSync(path.dirname(file), "r");
      try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
    }
  },

  /** Keep one verified event. Returns the line. Throws when it is not on disk (answer the sender an
   *  error so it sends again; never "ok"). `v` is writeFormat's answer. `seal(text)` is the service's
   *  MAC over the line's own bytes (createHold): the line is written as those bytes with
   *  `,"mac":"<64 hex>"` put before the closing brace, so the exact bytes the MAC covers are on disk. */
  append({ fs, path, dir, v, ingress, key, fields, seal, now = Date.now() }) {
    if (!dir) throw new Error("money journal: no folder");
    if (typeof seal !== "function") throw new Error("money journal: no key to seal a line with");
    if (!MONEY_JOURNAL.READS.includes(v)) throw new Error(`money journal: format ${v} is not one this release writes`);
    const line = { v, id: MONEY_JOURNAL.newId(now), ingress: String(ingress), key: String(key || ""), at: new Date(now).toISOString(), fields };
    const body = JSON.stringify(line);
    MONEY_JOURNAL.durableAppend({ fs, path, file: path.join(dir, MONEY_JOURNAL.FILES.lines),
      text: "\n" + body.slice(0, -1) + `,"mac":"${seal(body)}"}` + "\n" });
    return line;
  },

  /** Parse a journal's text: { lines, torn, notOurs }. A line that is not a whole JSON object with an
   *  id is torn (a cut mid-write: its sender was never answered "ok"). With `check(bytes, macHex)` (the
   *  journal's own lines), a line in a format this release reads counts only when its MAC is the
   *  service's own over its exact bytes: anything else is `notOurs` — written by something that does
   *  not hold this install's key — and is never applied (it is kept on disk and shown). A line in a
   *  format this release does not read is passed on as it is (kept, never applied: `pending`). */
  parseLines(text, check = null) {
    const lines = [];
    const notOurs = [];
    let torn = 0;
    for (const raw of String(text || "").split("\n")) {
      const s = raw.trim();
      if (!s) continue;
      let o = null;
      try { o = JSON.parse(s); } catch { o = null; }
      if (!(o && typeof o === "object" && !Array.isArray(o) && typeof o.id === "string" && o.id)) { torn++; continue; }
      if (check && MONEY_JOURNAL.READS.includes(o.v)) {
        const m = /^(.*),"mac":"([0-9a-f]{64})"\}$/.exec(s);
        if (!m || !check(m[1] + "}", m[2])) { notOurs.push(o.id); continue; }
        delete o.mac;
      }
      lines.push(o);
    }
    return { lines, torn, notOurs };
  },

  /** Everything a writer's folder holds: { lines (sealed by this service), applied (Set of ids), torn,
   *  notOurs (ids of lines that are not this service's own) }. */
  load({ fs, path, dir, check }) {
    if (typeof check !== "function") throw new Error("money journal: no key to check lines with");
    const read = (name) => { try { return fs.readFileSync(path.join(dir, name), "utf8"); } catch (e) { if (e && e.code === "ENOENT") return ""; throw e; } };
    const { lines, torn, notOurs } = MONEY_JOURNAL.parseLines(read(MONEY_JOURNAL.FILES.lines), check);
    const { applied, forgedMarks, forgedIds } = MONEY_JOURNAL.parseMarks(read(MONEY_JOURNAL.FILES.applied), check);
    return { lines, applied, torn, notOurs, forgedMarks, forgedIds };
  },

  /** The applied list: { applied (Set of ids), forgedMarks }. A mark counts only when the service sealed
   *  it (the same key, over "applied" + a newline + the mark's own bytes, so a line's seal can never pass
   *  for a mark's). A mark that does not check is NOT believed — its line is applied again through its
   *  normal path, where the ledger's own dedup keeps it to one — and it is counted (forgedMarks) and
   *  shown, never silently ignored: believing it would let a file-only writer make a kept payment count
   *  as applied and be deleted with the journal. A torn mark (a cut mid-write) is simply no mark. */
  parseMarks(text, check) {
    const applied = new Set();
    const forgedIds = new Set();
    let forgedMarks = 0;
    for (const raw of String(text || "").split("\n")) {
      const s = raw.trim();
      if (!s) continue;
      let o = null;
      try { o = JSON.parse(s); } catch { o = null; }
      if (!(o && typeof o === "object" && typeof o.id === "string" && o.id)) continue;
      const m = /^(.*),"mac":"([0-9a-f]{64})"\}$/.exec(s);
      if (!m || !check("applied\n" + m[1] + "}", m[2])) { forgedMarks++; forgedIds.add(o.id); continue; }
      applied.add(o.id);
    }
    return { applied, forgedMarks, forgedIds };
  },

  /** Record that a line was applied (outcome: "applied", or "same-event" for a second line of an
   *  event already applied). Flushed before the next line is tried. */
  markApplied({ fs, path, dir, id, outcome, seal, now = Date.now() }) {
    if (typeof seal !== "function") throw new Error("money journal: no key to seal a mark with");
    const body = JSON.stringify({ id, outcome, at: new Date(now).toISOString() });
    MONEY_JOURNAL.durableAppend({ fs, path, file: path.join(dir, MONEY_JOURNAL.FILES.applied),
      text: "\n" + body.slice(0, -1) + `,"mac":"${seal("applied\n" + body)}"}` + "\n" });
  },

  /** The lines still to apply, in order, split by what this release can do with them:
   *  { todo: lines it applies now, kept: lines in a format or of a kind it cannot apply (kept on disk,
   *  never dropped), sameEvent: lines whose key an earlier applied line already carried }. */
  pending({ lines, applied, forgedIds = new Set() }, knownIngress) {
    const todo = [];
    const kept = [];
    const sameEvent = [];
    // A line with a mark that fails its check (it MAY have been applied — the real mark damaged — or a
    // writer may want it dropped): applied again only where its path dedups durably on its key; a line
    // with no key, or of a path without that dedup, is held for a person (`markHeld`), never applied
    // twice and never dropped.
    const markHeld = [];
    const doneKeys = new Set(lines.filter((l) => applied.has(l.id) && l.key).map((l) => l.key));
    for (const l of lines) {
      if (applied.has(l.id)) continue;
      if (!MONEY_JOURNAL.READS.includes(l.v) || !knownIngress(l.ingress)) { kept.push(l); continue; }
      if (forgedIds.has(l.id) && !(l.key && MONEY_JOURNAL.DEDUP_DURABLE.includes(l.ingress))) { markHeld.push(l); continue; }
      if (l.key && doneKeys.has(l.key)) { sameEvent.push(l); continue; }
      todo.push(l);
    }
    return { todo, kept, sameEvent, markHeld };
  },

  /** The counts a person is shown, from the files as they are now. `failing` (id → a short reason)
   *  comes from the replay in this process. */
  summarize({ lines, applied, torn, notOurs = [], forgedMarks = 0, forgedIds = new Set() }, knownIngress, failing = new Map()) {
    const { todo, kept, markHeld } = MONEY_JOURNAL.pending({ lines, applied, forgedIds }, knownIngress);
    const waiting = todo.length + kept.length + notOurs.length + markHeld.length;
    const reasons = [];
    if (notOurs.length) reasons.push(`${notOurs.length} not applied: not written by this install`);
    if (markHeld.length) reasons.push(`${markHeld.length} held for a person: its "applied" mark is not this install's and it has no key to deduplicate on, so applying it again could count it twice`);
    if (forgedMarks) reasons.push(`${forgedMarks} "applied" mark(s) not written by this install: not believed (their lines are applied through their normal path, once)`);
    if (kept.length) reasons.push(`${kept.length} in a format or of a kind this release cannot apply (kept for a release that can)`);
    const failed = todo.filter((l) => failing.has(l.id));
    if (failed.length) reasons.push(`${failed.length} not applied yet: ${[...new Set(failed.map((l) => failing.get(l.id)))].slice(0, 3).join("; ")}`);
    return {
      kept: lines.length, applied: lines.filter((l) => applied.has(l.id)).length, waiting, torn, notOurs: notOurs.length, forgedMarks, markHeld: markHeld.length,
      firstAt: lines.length ? lines[0].at : null, lastAt: lines.length ? lines[lines.length - 1].at : null, reasons,
    };
  },

  /** Write status.json whole (a temporary file renamed over it). Never throws: the counts are for
   *  people, and a failure to write them must not fail a webhook or a replay. */
  writeStatus({ fs, path, statusDir, status }) {
    try {
      const file = path.join(statusDir, MONEY_JOURNAL.FILES.status);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(status) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch { /* counts only */ }
  },

  /** Every line applied (none waiting): the journal's files are removed — the lines hold names and
   *  messages, kept no longer than needed — and status.json keeps the counts of that update. The
   *  journal first: a cut between the two leaves an applied list with no journal, which the next
   *  load treats as empty and the next finish removes. Returns true when it finished. */
  finishIfDone({ fs, path, dir, statusDir = dir, check, knownIngress, writer, now = Date.now() }) {
    const state = MONEY_JOURNAL.load({ fs, path, dir, check });
    const { todo, kept, markHeld } = MONEY_JOURNAL.pending(state, knownIngress);
    // A line that is not this service's own, or one held for a person, stays on disk for a person to
    // look at (never applied, never dropped): the journal is not finished while one is there.
    if (todo.length || kept.length || markHeld.length || state.notOurs.length) return false;
    const s = MONEY_JOURNAL.summarize(state, knownIngress);
    if (!state.lines.length && !state.torn) {
      try { fs.unlinkSync(path.join(dir, MONEY_JOURNAL.FILES.applied)); } catch { /* none */ }
      return false;
    }
    // The finished update's counts. A mark that was not believed is history now — its line was applied
    // through its normal path, once — so it is kept as that (forgedMarksResolved), never as a standing
    // count a reader could take for something still to look at.
    const { forgedMarks, ...rest } = s;
    MONEY_JOURNAL.writeStatus({ fs, path, statusDir, status: { v: 1, writer, ...rest, forgedMarks: 0, forgedMarksResolved: forgedMarks, waiting: 0, doneAt: new Date(now).toISOString() } });
    fs.unlinkSync(path.join(dir, MONEY_JOURNAL.FILES.lines));
    try { fs.unlinkSync(path.join(dir, MONEY_JOURNAL.FILES.applied)); } catch { /* none */ }
    return true;
  },

  /** A short reason for a person (status, a log line): the error's code or class, never its text (an
   *  error from a payment's path can carry a donor's name). */
  reasonOf(e) {
    if (e && typeof e.code === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(e.code)) return e.code;
    if (e && typeof e.name === "string" && /^[A-Za-z]{1,40}$/.test(e.name)) return e.name;
    return "error";
  },

  /** The hold of one service (`writer`: its folder's name), read from its environment: BB_DOOR_DIR
   *  (the door folder, mounted read-only) and BB_MONEY_JOURNAL_DIR (its own journal folder). With
   *  either missing — an install that is not a bundle — the hold is never on and nothing replays.
   *    keep(ingress, key, fields)  null when nothing is held; the kept line once it is on disk (answer
   *                                the sender ok); a THROW when the door is closed and the line could
   *                                not be written (answer an error; never ok)
   *    holding()                   the hold is on right now (the ledger's choke point asks)
   *    register(ingress, apply)    the normal path of one ingress; apply(fields, line) resolves once
   *                                that path has answered
   *    pass() / start() / stop()   the replay (the rules are at the top of this file and in
   *                                stream-api/money-hold.js)
   */
  createHold({ env, fs, path, crypto, writer, spacingMs = MONEY_JOURNAL.SPACING_MS, passMs = MONEY_JOURNAL.PASS_MS, now = () => Date.now(),
    sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); }) }) {
    const J = MONEY_JOURNAL;
    const reasonOf = MONEY_JOURNAL.reasonOf;
    const doorDir = env.BB_DOOR_DIR || '';
    const dir = env.BB_MONEY_JOURNAL_DIR || '';
    // The counts, in a folder of their own (BB_MONEY_STATUS_DIR): what reads them (the site's Updates
    // page, the host) never needs the lines, so it is never given them.
    const statusDir = env.BB_MONEY_STATUS_DIR || dir;
    // The MAC key: derived (HMAC-SHA256, labeled with the writer) from this service's own key file
    // (BB_MONEY_KEY_FILE, mounted read-only; on a bundle root-owned, readable only through a group the
    // service alone is given — install/blackbranch money_keys), never the file's bytes themselves.
    // What the seal stops: any writer with file access only — another tool, a stray edit, a restore
    // gone wrong, another service. What it does NOT stop: an account with the SAME uid as this process
    // (on a bundle the services' own account, 60790, which no login account has — 1000 on a box whose
    // services were not moved yet, often the first login user), root, and the Docker group can read this
    // process's environment and its files and, where the kernel lets them attach, its memory — and with
    // them every secret it runs with, the database's password included. They are outside what this
    // check can prove.
    // No usable key with the folders configured = REFUSE, never "no hold": while the door is closed by an
    // updater that replays, every money ingress answers its error (keep throws) and the ledger's choke
    // point refuses (holding() is true), the same direction as a journal that cannot be written. With
    // the door open payments flow as always; the state is written to key.json for people (status, the
    // Updates page, the daily check), and the replay waits (it cannot check a line).
    const configured = Boolean(doorDir && dir);
    let macKey = null;
    let keyProblem = null; // why the key is unusable: 'not configured', 'missing', 'unreadable', 'too short', …
    if (configured) {
      if (!env.BB_MONEY_KEY_FILE || !crypto) keyProblem = 'not configured';
      else {
        try {
          const secret = fs.readFileSync(env.BB_MONEY_KEY_FILE);
          if (secret.length >= 32) macKey = crypto.createHmac("sha256", secret).update(`blackbranch money journal mac v1 ${writer}`).digest();
          else keyProblem = 'too short';
        } catch (e) { keyProblem = e && e.code === 'ENOENT' ? 'missing' : e && (e.code === 'EACCES' || e.code === 'EPERM') ? 'unreadable' : reasonOf(e); }
      }
      if (keyProblem) console.error(`[money-hold] the journal's key is not usable (${keyProblem}): payments that arrive while an update has the front door closed will be REFUSED (their senders send them again) until it is — and kept lines wait`);
      // For people only (nothing reads it to decide): key.json beside the counts.
      try {
        const file = path.join(statusDir, 'key.json');
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ v: 1, writer, ok: !keyProblem, problem: keyProblem, at: new Date(now()).toISOString() }) + "\n", { mode: 0o600 });
        fs.renameSync(tmp, file);
      } catch { /* for people only */ }
    }
    const enabled = Boolean(configured && macKey);
    const seal = (text) => crypto.createHmac("sha256", macKey).update(text, "utf8").digest("hex");
    const check = (text, mac) => {
      const want = Buffer.from(seal(text), "hex");
      const got = Buffer.from(mac, "hex");
      return got.length === want.length && crypto.timingSafeEqual(got, want);
    };
    const appliers = new Map();
    const failing = new Map(); // line id → reason, for the status
    const said = { torn: 0, kept: 0, notOurs: 0, forgedMarks: 0, markHeld: 0 }; // the last counts said, so a waiting journal is not said every pass
    let timer = null;
    let running = null;
    let stopped = false;

    const known = (ingress) => appliers.has(ingress);

    /** The format to keep a line in right now, or null when nothing is held. */
    function format() { return configured ? J.writeFormat({ fs, path, doorDir }) : null; }

    function writeStatus() {
      if (!enabled) return;
      try {
        const state = J.load({ fs, path, dir, check });
        if (!state.lines.length && !state.notOurs.length && !state.forgedMarks) return; // the last finished update's counts stay as they are
        J.writeStatus({ fs, path, statusDir, status: { v: 1, writer, ...J.summarize(state, known, failing), doneAt: null, updatedAt: new Date(now()).toISOString() } });
      } catch (e) { console.warn(`[money-hold] status not written: ${reasonOf(e)}`); }
    }

    // `fields` may be a function: it is called only when the line is really kept, so a path with the
    // hold off does nothing more than the one check (format()) before going on as it always did.
    function keep(ingress, key, fields) {
      const v = format();
      if (v == null) return null;
      if (!macKey) {
        const e = new Error(`money journal: the key is not usable (${keyProblem}) — refused, never written to the ledger`);
        e.code = 'NO_JOURNAL_KEY';
        throw e;
      }
      const line = J.append({ fs, path, dir, v, ingress, key, fields: typeof fields === "function" ? fields() : fields, seal, now: now() });
      // Ids only — never a name or a message (the line itself holds them, on disk, mode 600).
      console.log(`[money-hold] KEPT ${ingress} key=${line.key || '(none)'} line=${line.id}: the front door is closed for an update — applied once it opens`);
      writeStatus();
      return line;
    }

    /** Is the hold on right now (the door closed by an updater that replays)? alert.js asks it before
     *  any ledger write. */
    function holding() { return format() != null; }

    /** Register the normal path of one ingress: `apply(fields, line)` resolves once that path has
     *  answered (the ledger wrote it, or said it already holds it). */
    function register(ingress, apply) { appliers.set(ingress, apply); }

    async function passOnce() {
      if (!enabled || stopped) return { applied: 0 };
      if (J.doorClosed({ fs, path, doorDir })) return { applied: 0, waiting: 'door' };
      let state;
      try { state = J.load({ fs, path, dir, check }); } catch (e) { console.error(`[money-hold] the journal could not be read (${reasonOf(e)}) — kept lines wait`); return { applied: 0 }; }
      if (state.forgedMarks !== said.forgedMarks && (said.forgedMarks = state.forgedMarks)) {
        console.error(`[money-hold] ${state.forgedMarks} "applied" mark(s) in the journal were NOT written by this install — not believed; their lines are applied through their normal path: ${dir}`);
      }
      if (state.notOurs.length !== said.notOurs && (said.notOurs = state.notOurs.length)) {
        console.error(`[money-hold] ${state.notOurs.length} line(s) in the journal were NOT written by this install (no valid seal) — never applied, kept for a person to look at: ${dir}`);
      }
      if (!state.lines.length) { if (!J.finishIfDone({ fs, path, dir, statusDir, check, knownIngress: known, writer, now: now() })) writeStatus(); return { applied: 0 }; }
      const { todo, kept, sameEvent, markHeld } = J.pending(state, known);
      if (markHeld.length !== said.markHeld && (said.markHeld = markHeld.length)) {
        console.error(`[money-hold] ${markHeld.length} line(s) HELD for a person: an "applied" mark not written by this install, and no key to deduplicate on — not applied again (it could count twice), never dropped: ${dir}`);
      }
      if (state.torn !== said.torn && (said.torn = state.torn)) console.warn(`[money-hold] ${state.torn} torn line(s) in the journal: a write cut off before it was answered "ok" (its sender sends it again) — not applied`);
      const doneKeys = new Set();
      let applied = 0;
      for (const l of sameEvent) {
        J.markApplied({ fs, path, dir, id: l.id, outcome: 'same-event', seal, now: now() });
      }
      for (const l of todo) {
        if (stopped || J.doorClosed({ fs, path, doorDir })) break; // the next update closed it again: wait
        if (l.key && doneKeys.has(l.key)) {
          J.markApplied({ fs, path, dir, id: l.id, outcome: 'same-event', seal, now: now() });
          continue;
        }
        try {
          await appliers.get(l.ingress)(l.fields, l);
        } catch (e) {
          const why = reasonOf(e);
          if (failing.get(l.id) !== why) console.error(`[money-hold] ${l.ingress} key=${l.key || '(none)'} line=${l.id} NOT applied yet (${why}) — kept, tried again in ${Math.round(passMs / 1000)} s; the lines after it go on`);
          failing.set(l.id, why);
          continue;
        }
        J.markApplied({ fs, path, dir, id: l.id, outcome: 'applied', seal, now: now() });
        failing.delete(l.id);
        if (l.key) doneKeys.add(l.key);
        applied++;
        console.log(`[money-hold] APPLIED ${l.ingress} key=${l.key || '(none)'} line=${l.id}`);
        await sleep(spacingMs);
      }
      if (kept.length !== said.kept && (said.kept = kept.length)) console.warn(`[money-hold] ${kept.length} kept line(s) are in a format or of a kind this release cannot apply — kept on disk for a release that can (never dropped)`);
      if (!J.finishIfDone({ fs, path, dir, statusDir, check, knownIngress: known, writer, now: now() })) writeStatus();
      else console.log(`[money-hold] every kept line is applied (${state.lines.length} kept in all) — the journal is cleared`);
      return { applied };
    }

    /** One pass at a time: a pass still running when the next is due is not doubled. */
    function pass() {
      if (!running) running = passOnce().catch((e) => { console.error(`[money-hold] replay pass failed: ${reasonOf(e)}`); return { applied: 0 }; }).finally(() => { running = null; });
      return running;
    }

    function start() {
      if (!enabled || timer) return;
      timer = setInterval(() => { void pass(); }, passMs);
      if (timer.unref) timer.unref();
      void pass();
    }

    /** Shutdown: no new pass; the running one finishes the line it is applying (its ledger write must
     *  land before the pool ends) and stops before the next. */
    async function stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      if (running) await running;
    }

    return { enabled, keep, holding, register, pass, start, stop };
  },
};
