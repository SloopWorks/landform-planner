import { z } from "zod";
import type { Bindings } from "./http.ts";

// The secret maps verified sign-in aliases to an immutable account subject.
// Handles, display names, waitlist entries and client input never grant access.
const mailboxes = z.array(z.string().trim().toLowerCase().max(254).pipe(z.email())).max(32);
const invitations = z
  .array(
    z.strictObject({
      subject: z.string().regex(/^(?:[1-9]\d{0,19}|email:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/),
      emails: mailboxes,
      lookupOnly: mailboxes.default([]),
    }),
  )
  .max(100);

function entries(env: Bindings) {
  if (!env.LANDFORM_INVITES) return [];
  try {
    const rows = invitations.parse(JSON.parse(env.LANDFORM_INVITES));
    const subjects = new Set<string>();
    const aliases = new Set<string>();
    for (const { subject, emails, lookupOnly } of rows) {
      if (
        subjects.has(subject) ||
        ((subject.startsWith("email:") || lookupOnly.length > 0) && !emails.length)
      )
        return [];
      subjects.add(subject);
      for (const email of [...emails, ...lookupOnly]) {
        if (aliases.has(email)) return [];
        aliases.add(email);
      }
    }
    return rows;
  } catch {
    // Fail closed on the entire configuration. Never log secret parse errors.
    return [];
  }
}

export function hasInvites(env: Bindings) {
  return entries(env).some(({ emails }) => emails.length > 0);
}

export function hasGithubInvites(env: Bindings) {
  return entries(env).some(({ subject }) => !subject.startsWith("email:"));
}

// An older or shared mailbox identifies an invitation, but possession of
// that mailbox alone must never authenticate the person.
export function invitationFor(env: Bindings, email: string) {
  const address = email.trim().toLowerCase();
  for (const { subject, emails, lookupOnly } of entries(env)) {
    if (emails.includes(address)) return { subject, destination: address };
    if (lookupOnly.includes(address)) return { subject, destination: emails[0] };
  }
  return null;
}

export function invitedSubject(env: Bindings, email: string) {
  return invitationFor(env, email)?.subject ?? null;
}

export function isInvited(env: Bindings, subject: string) {
  return entries(env).some((row) => row.subject === subject);
}

// Only the explicitly opted-in loopback preview may use live map data without
// an account. This never creates a profile or bypasses project authorization.
export function localTerrain(req: Request, env: Bindings) {
  if (env.LOCAL_TERRAIN !== "1") return false;
  const url = new URL(req.url);
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}
