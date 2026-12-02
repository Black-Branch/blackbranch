"use client";

// Admin Panel › Site › Community › Roles: the ladder, top down, each rung with what it can do
// (spec 2026-10-23 §4.2). A role's name, colour and whether it is its own group in the member list
// are the streamer's; its level and key are fixed (the route refuses a level change). A save goes
// through the page's one save: the database first, then the host. The member list reads the new
// names and colours through its own ladder fetch.

import { useState } from "react";
import type { RoleRow } from "@/app/lib/community/desired";
import { ColorInput, Toggle } from "@/app/components/SettingsControls";
import type { Save } from "./ChannelsPage";
import { SettingRow, CardTitle } from "@/app/components/SettingRows";
import { btn, card, chip, input } from "./parts";

/** What each built-in rung may do, in a few words: part of the role's own label (task 101 review B —
 *  a choice of privilege needs its meaning, as the label, not as a paragraph under it). Each rung
 *  can do everything the ones below it can; the full list is the wiki's. A role of your own has
 *  none: it sits between the rungs around it. */
const POWERS: Record<string, string> = {
  admin: "everything",
  staff: "mod powers and channels",
  mod: "remove, ban, time out, pin",
  bot: "mod powers, listed with bots",
  supporter: "posts in Supporter channels",
  member: "posts, reacts, uploads",
  timeout: "read only",
};

/** A role's name with what it may do. */
function RoleName({ label, powers, colour }: { label: string; powers?: string; colour?: string | null }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5">
      {colour && <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: colour }} />}
      <span>{label}</span>
      {powers && <span className="text-xs text-secondary" data-role-powers>· {powers}</span>}
    </span>
  );
}

const NAME_MAX = 40;
/** The colour a role starts from when one is first given. */
const FIRST_COLOUR = "#808080";
const HEX = /^#[0-9a-fA-F]{6}$/;

function RoleEditor({ role, save, onDone }: { role: RoleRow; save: Save; onDone: () => void }) {
  const [label, setLabel] = useState(role.label);
  const [colour, setColour] = useState<string | null>(role.colour);
  const [hoist, setHoist] = useState(role.hoist);
  const [busy, setBusy] = useState(false);
  const name = label.trim();
  // Why Save is off, said beside it (a disabled button alone tells nobody what to fix).
  const why = name.length < 1 ? "A role needs a name."
    : name.length > NAME_MAX ? `A name is ${NAME_MAX} characters at most.`
    : colour !== null && !HEX.test(colour) ? "A color is written as # and six letters or digits, like #33aa55."
    : null;
  const valid = why === null;
  const whyId = `role-why-${role.key}`;

  async function submit() {
    if (!valid || busy) return;
    setBusy(true);
    const ok = await save(`/api/admin/community/roles/${encodeURIComponent(role.key)}`, "PATCH",
      { label: name, colour: colour === null ? null : colour.toLowerCase(), hoist });
    setBusy(false);
    if (ok) onDone();
  }

  return (
    <form aria-label={`Edit ${role.label}`} className="basis-full space-y-2 pt-1"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="flex items-center gap-2 text-xs text-body-dim">
        <span className="w-24 shrink-0">Name</span>
        <input type="text" className={input} value={label} maxLength={NAME_MAX + 10} aria-label="Name"
          onChange={(e) => setLabel(e.target.value)} />
      </label>
      <div className="flex flex-wrap items-center gap-2 text-xs text-body-dim">
        <span className="w-24 shrink-0">Color</span>
        <Toggle on={colour !== null} label="Use a color" onToggle={() => setColour(colour === null ? FIRST_COLOUR : null)} />
        {colour !== null && <ColorInput value={colour} onChange={setColour} />}
      </div>
      <div className="flex items-center gap-2 text-xs text-body-dim">
        <Toggle on={hoist} label="Own group in member list" onToggle={() => setHoist(!hoist)} />
        <span>Own group in member list</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={btn} disabled={!valid || busy} aria-describedby={why ? whyId : undefined}>Save</button>
        <button type="button" className={btn} onClick={onDone}>Cancel</button>
        {why && <span id={whyId} className="text-xs text-body-dim">{why}</span>}
      </div>
    </form>
  );
}

/** Each role on one line (the row rules): its name with what it may do, its labels and Edit. */
export default function RolesPage({ roles, save }: { roles: readonly RoleRow[]; save: Save }) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section className={card} aria-label="Roles">
      <CardTitle title="Roles" />
      <ul className="mt-2">
        <li className="py-1.5" data-role="creator">
          <SettingRow layout="line" name={<RoleName label="Creator" powers="everything, never listed" />} />
        </li>
        {roles.map((r) => (
          <li key={r.key} className="border-t border-edge py-1.5" data-role={r.key}>
            <SettingRow layout="line"
              name={<RoleName label={r.label} powers={POWERS[r.key]} colour={r.colour} />}
              control={
                <>
                  {r.hoist && <span className={chip}>Listed apart</span>}
                  {editing !== r.key && <button type="button" className={btn} aria-label={`Edit ${r.label}`} onClick={() => setEditing(r.key)}>Edit</button>}
                </>
              }>
              {editing === r.key && <RoleEditor role={r} save={save} onDone={() => setEditing(null)} />}
            </SettingRow>
          </li>
        ))}
      </ul>
    </section>
  );
}
