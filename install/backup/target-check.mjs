// The box's check of where a backup may go, run inside the backup container before ANY restic call
// (install/backup/run.sh `target_ready`). restic runs as root and connects wherever its address
// says, so an address is a way to make the box reach something; this refuses that:
//   1. the shape — the settings layer's own rule, checkBackupTarget (config/instance-schema.mjs):
//      local takes no address; s3 = s3:https://<host>[:port]/<bucket>[/<folder>]; sftp =
//      sftp:<user>@<host>:/<folder> or sftp://<user>@<host>:<port>/<folder>; nothing else;
//   2. where the host resolves — never loopback, link-local (169.254.0.0/16 — cloud metadata —
//      and fe80::/10), carrier-grade NAT (100.64.0.0/10 — Alibaba's metadata, Tailscale), AWS's
//      IMDS range fd00:ec2::/32, site-local, multicast, unspecified or reserved, never the bundle's
//      own network or Docker's default bridge; IPv6 forms that carry an IPv4 (mapped, compatible,
//      NAT64, 6to4) are judged as that IPv4; localhost names and metadata.google.internal are
//      refused before any lookup. Private addresses (10/8, 172.16/12, 192.168/16, fc00::/7) stay
//      allowed: a NAS at home is a real SFTP target;
//   3. the pin — the checked address is written into THIS container's /etc/hosts and the name is
//      resolved again: restic and ssh then use the address that was checked, so a DNS answer that
//      changes between the check and the connection (rebinding) cannot move them.
// Prints one line `BBCHECK {json}`; exits 1 with the reason in plain words on stdout.
import { lookup as dnsLookup } from "node:dns/promises";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
// The address rule is the release's config/address-rule.mjs — ONE rule with the webhook output's
// (stream-api's generated copy). In the container this file is /bb-backup/target-check.mjs and the
// release's config/ is mounted at /config, which is where ../../config resolves from there too.
import { ADDRESS_RULE } from "../../config/address-rule.mjs";

const { normalizeAddress, addressProblem: ruleProblem, nameProblem, judgeAnswers } = ADDRESS_RULE;
/** One address against the refused ranges → null, or why it is refused (as a backup target). */
export const addressProblem = (address, subnet) => ruleProblem(address, subnet, "backup targets");
export { normalizeAddress };

/**
 * The whole check. Injectable for tests: `lookup(host)` → [{ address }], `pin(host, ip)` writes the
 * pin. Returns { ok: true, repository, host, address } or { ok: false, error }.
 */
export async function checkTarget({ target, repository, subnet, check, lookup = (h) => dnsLookup(h, { all: true, verbatim: true }), pin }) {
  const shape = check(target, repository);
  if (!shape.ok) return { ok: false, error: shape.error };
  if (!shape.host) return { ok: true, repository: null, host: null, address: null }; // local: the box's own folder
  const host = shape.host;
  const named = nameProblem(host);
  if (named) return { ok: false, error: named };
  if (ADDRESS_RULE.ipFamily(host)) {
    const p = addressProblem(host, subnet);
    return p ? { ok: false, error: p } : { ok: true, repository, host, address: normalizeAddress(host).address };
  }
  const raw = async () => { try { return (await lookup(host)).map((r) => r.address); } catch { return []; } };
  const resolve = async () => (await raw()).map((a) => normalizeAddress(a)?.address ?? `invalid:${a}`);
  // Every answer must be allowed: a name that ALSO points at 127.0.0.1 is refused, not filtered — so
  // nothing can be left over to fall back to.
  const judged = judgeAnswers(host, await raw(), subnet, "backup targets");
  if (!judged.ok) return { ok: false, error: judged.error };
  const address = judged.address;
  pin(host, address);
  // After the pin the name must answer with exactly the pinned address, compared in canonical form
  // (::ffff:1.2.3.4 IS 1.2.3.4) and as a whole set — a second answer beside it is a change too.
  const again = [...new Set(await resolve())];
  if (again.length !== 1 || again[0] !== address) {
    return { ok: false, error: `${host} changed between the check and the connection (resolved to ${again.join(", ") || "nothing"} after ${address}) — refused` };
  }
  return { ok: true, repository, host, address };
}

async function main() {
  const dir = process.env.BB_CONFIG_DIR || path.join(path.dirname(new URL(import.meta.url).pathname), "../../config");
  const { checkBackupTarget } = await import(pathToFileURL(path.join(dir, "instance-schema.mjs")).href);
  const r = await checkTarget({
    target: process.env.BK_TARGET || "local", repository: process.env.BK_REPOSITORY || "", subnet: process.env.BB_SUBNET || "",
    check: checkBackupTarget,
    pin: (host, ip) => appendFileSync(process.env.BB_HOSTS_FILE || "/etc/hosts", `${ip} ${host}\n`),
  });
  if (!r.ok) { process.stdout.write(`${r.error}\n`); process.exit(1); }
  process.stdout.write(`BBCHECK ${JSON.stringify({ ok: true, host: r.host, address: r.address })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
