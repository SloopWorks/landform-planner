import { z } from "zod";
import { hasInvites, invitationFor } from "./access.ts";
import { issueWebSession } from "./auth.ts";
import { check, parse, read, reply } from "./http.ts";
import type { Bindings } from "./http.ts";

const minute = 60_000;
const day = 1440 * minute;
const lifetime = 10 * minute;
const address = z.string().trim().toLowerCase().max(254).pipe(z.email());
const start = z.strictObject({ email: address });
const verify = start.extend({ challenge: z.uuid(), code: z.string().regex(/^\d{8}$/) });
const invalid = "That code is incorrect or expired. Try again or request a new code.";

export function emailEnabled(env: Bindings): boolean {
  return !!(
    env.DB &&
    env.EMAIL &&
    env.EMAIL_FROM &&
    env.EMAIL_SECRET &&
    env.EMAIL_SECRET.length >= 43 &&
    hasInvites(env)
  );
}

function newCode() {
  const random = new Uint32Array(1);
  do crypto.getRandomValues(random);
  while (random[0] >= 4200000000);
  return String(random[0] % 100000000).padStart(8, "0");
}

// A database export alone cannot be used to enumerate mailboxes or short codes.
async function signature(env: Bindings, ...data: string[]) {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    bytes.encode(env.EMAIL_SECRET!),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const tag = await crypto.subtle.sign("HMAC", key, bytes.encode(JSON.stringify(data)));
  return btoa(String.fromCharCode(...new Uint8Array(tag)));
}

async function deliver(env: Bindings, email: string, challenge: string) {
  const invite = invitationFor(env, email);
  if (!invite) return;
  const { subject, destination } = invite;
  const code = newCode();
  const mailbox = await signature(env, "mailbox", destination);
  const proof = await signature(env, "proof", subject, email, destination, challenge, code);
  const now = Date.now();
  // The quota decision and reservation are a single primary D1 write. Neither
  // a delayed send nor a rejected address should grant unbounded retries.
  const reserved = await env.DB.prepare(
    `
    INSERT INTO email_challenges(challenge, mailbox, proof, created)
    SELECT ?,?,?,?
    WHERE NOT EXISTS (SELECT 1 FROM email_challenges WHERE mailbox=? AND created>?)
      AND (SELECT count(*) FROM email_challenges WHERE mailbox=? AND created>?) < 6
      AND (SELECT count(*) FROM email_challenges WHERE created>?) < 25
  `,
  )
    .bind(challenge, mailbox, proof, now, mailbox, now - minute, mailbox, now - day, now - day)
    .run();
  if (reserved.meta.changes !== 1) return;
  try {
    await env.EMAIL!.send({
      from: env.EMAIL_FROM!,
      to: destination,
      subject: "Your Landform Planner sign-in code",
      text:
        "Enter " +
        code +
        " in the Landform Planner window where you requested it. This code expires in 10 minutes.\n\nNever share this code. If you didn’t request it, you can ignore this email.\n\nSloopWorks LLC",
    });
  } catch {
    await env.DB.prepare("UPDATE email_challenges SET proof=NULL WHERE challenge=?").bind(challenge).run();
    throw new Error("Delivery failed");
  }
}

export async function emailRoute(
  req: Request,
  env: Bindings,
  route: string,
  ctx?: { waitUntil(work: Promise<unknown>): void },
) {
  check(emailEnabled(env), 503, "Email sign-in is temporarily unavailable.");
  const body = await read(req, 1024);
  if (route === "POST email/start") {
    const { email } = parse(start, body);
    const challenge = crypto.randomUUID();
    // Return the same status, shape and random challenge even for a nonmember,
    // throttled address or failed delivery. No provider errors or addresses in logs.
    const work = deliver(env, email, challenge).catch(() =>
      console.warn("Landform sign-in delivery unavailable"),
    );
    if (ctx) ctx.waitUntil(work);
    else await work;
    return reply({ challenge }, 202);
  }

  const { email, challenge, code } = parse(verify, body);
  const invite = invitationFor(env, email);
  const subject = invite?.subject;
  const proof = await signature(
    env,
    "proof",
    subject ?? "",
    email,
    invite?.destination ?? "",
    challenge,
    code,
  );
  // Charge a guess and consume the winning proof atomically. Two correct
  // submissions can never both succeed, even when routed to different isolates.
  const result = await env.DB.prepare(
    `
    UPDATE email_challenges
    SET attempts=attempts+1, proof=CASE WHEN proof=? THEN NULL ELSE proof END
    WHERE challenge=? AND proof IS NOT NULL AND attempts<5 AND created>?
    RETURNING proof IS NULL AS accepted
  `,
  )
    .bind(proof, challenge, Date.now() - lifetime)
    .first<{ accepted: number }>();
  check(subject && result?.accepted === 1, 401, invalid);
  return reply({ signedIn: true }, 200, await issueWebSession(env, subject));
}

export async function cleanupEmail(env: Bindings, now: number) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM email_challenges WHERE created<=?").bind(now - day),
    env.DB.prepare("UPDATE email_challenges SET proof=NULL WHERE proof IS NOT NULL AND created<=?").bind(
      now - lifetime,
    ),
  ]);
}
