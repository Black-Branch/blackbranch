// A short-lived OAuth state cookie, sealed (task 70's F2; for every link flow that keeps its state in
// a cookie — task 71's membership link reuses it). Two locks, either of which stops a planted cookie:
//   • the name: `__Host-<name>` with path /, Secure and no Domain — a browser accepts such a cookie
//     only from this exact host over https, so a sibling host cannot set it;
//   • an HMAC-SHA256 with a key DERIVED from the site's own session secret for this one purpose, so
//     the raw secret never signs a value an outsider can read beside its MAC.
// Rotation is additive, as the session secret's own (ADR 0011): the newest secret (AUTH_SECRET)
// signs, and every live line (AUTH_SECRET, AUTH_SECRET_1…_3) verifies, so a rotation never fails a
// sign-in that was in flight. No secret at all → sealing throws (the flow refuses, never unsigned).
// Nothing of a cookie that fails its MAC, its purpose or its age is decoded. Pure.
import { createHmac, timingSafeEqual } from "node:crypto";

/** The live session secrets, newest first, empty and duplicate lines left out. */
export function stateSecrets(env: Record<string, string | undefined> = process.env): string[] {
  const all = [env.AUTH_SECRET, env.AUTH_SECRET_1, env.AUTH_SECRET_2, env.AUTH_SECRET_3];
  return [...new Set(all.filter((s): s is string => typeof s === "string" && s.length > 0))];
}

const keyFor = (secret: string, purpose: string) => createHmac("sha256", secret).update(`sealed state cookie v1: ${purpose}`).digest();
const macOf = (secret: string, purpose: string, issuedAt: string, payload: string) =>
  createHmac("sha256", keyFor(secret, purpose)).update(`${issuedAt}.${payload}`).digest();

/** `v1.<issued ms>.<payload b64url>.<mac b64url>`, signed with the newest secret. */
export function sealState(purpose: string, data: unknown, secrets: string[], now: number = Date.now()): string {
  const secret = secrets[0];
  if (!secret) throw new Error("no secret to seal the state with");
  const issuedAt = String(Math.floor(now));
  const payload = Buffer.from(JSON.stringify(data), "utf8").toString("base64url");
  return `v1.${issuedAt}.${payload}.${macOf(secret, purpose, issuedAt, payload).toString("base64url")}`;
}

const FUTURE_SKEW_MS = 60_000;

/** The sealed data, or null: a bad shape, a MAC no live secret made, another purpose, too old. */
export function openState(purpose: string, raw: string | undefined | null, secrets: string[], maxAgeMs: number, now: number = Date.now()): unknown {
  if (typeof raw !== "string" || !secrets.length) return null;
  const parts = raw.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  const [, issuedAt, payload, sig] = parts as [string, string, string, string];
  if (!/^\d{1,16}$/.test(issuedAt) || !payload || !sig) return null;
  const given = Buffer.from(sig, "base64url");
  const ok = secrets.some((s) => {
    const want = macOf(s, purpose, issuedAt, payload);
    return given.length === want.length && timingSafeEqual(given, want);
  });
  if (!ok) return null;
  const age = now - Number(issuedAt);
  if (age > maxAgeMs || age < -FUTURE_SKEW_MS) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/** The cookie's name and attributes: `__Host-` requires exactly these (Secure, path /, no Domain).
 *  Clearing it uses the same with maxAge 0 — a browser refuses a `__Host-` cookie set otherwise. */
export function hostCookie(name: string, maxAgeSeconds: number) {
  return {
    name: `__Host-${name}`,
    options: { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/", maxAge: maxAgeSeconds },
  };
}
