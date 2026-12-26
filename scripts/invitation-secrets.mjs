import { randomBytes } from "node:crypto";
import { hasGithubInvites, hasInvites, invitedSubject } from "../worker/platform/access.ts";

// Pipe a private JSON file into this helper and the result directly to
// Wrangler. Never send secret values or Zod errors to the terminal.
if (process.stdout.isTTY || process.stdin.isTTY) {
  console.error("Use a private file for input and pipe output directly to Wrangler.");
  process.exit(1);
}
let raw = "";
process.stdin.setEncoding("utf8");
for await (const part of process.stdin) {
  raw += part;
  if (Buffer.byteLength(raw) > 65536) process.exit(1);
}
try {
  const invites = JSON.parse(raw);
  const env = { LANDFORM_INVITES: JSON.stringify(invites) };
  if (Buffer.byteLength(env.LANDFORM_INVITES) > 5000 || !(hasGithubInvites(env) || hasInvites(env)))
    throw Error();
  for (const row of invites) {
    for (const email of [...row.emails, ...(row.lookupOnly ?? [])])
      if (invitedSubject(env, email) !== row.subject) throw Error();
  }
  // Rotate even when returning to a previously used list. Stale cookies and
  // pending headset and email challenges must never regain access.
  console.error("Validated " + invites.length + " invitation records.");
  process.stdout.write(JSON.stringify({ ...env, EMAIL_SECRET: randomBytes(32).toString("base64url") }));
} catch {
  console.error("Invalid invitations. Check identities, email formats, duplicate aliases and total size.");
  process.exitCode = 1;
}
