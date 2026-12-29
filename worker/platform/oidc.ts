import type { LinkProvider as Provider } from "../../shared/account.ts";
import { createRemoteJWKSet, customFetch, importPKCS8, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { digest, readText } from "./http.ts";
import type { Bindings } from "./http.ts";

// Pin every endpoint, including the verification keys. Neither a callback nor a
// token header can select a server to receive a code, secret or key request.
const providers = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    keys: "https://www.googleapis.com/oauth2/v3/certs",
    issuer: ["https://accounts.google.com", "accounts.google.com"],
  },
  apple: {
    authorize: "https://appleid.apple.com/auth/authorize",
    token: "https://appleid.apple.com/auth/token",
    keys: "https://appleid.apple.com/auth/keys",
    issuer: "https://appleid.apple.com",
  },
};

interface Challenge {
  callback: string;
  nonce: string;
  verifier: string;
}
interface Identity {
  subject: string;
  email?: string;
  authoritative: boolean;
}

const present = (s?: string): s is string => typeof s === "string" && /^\S+$/.test(s);
const validTeamOrKeyId = (s?: string): s is string => present(s) && /^[A-Z0-9]{10}$/.test(s);
function credentials(env: Bindings, provider: Provider) {
  if (provider === "google") {
    const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret } = env;
    if (present(id) && present(secret)) return { id, secret: () => secret };
  } else if (provider === "apple") {
    const { APPLE_CLIENT_ID: id, APPLE_KEY_ID: kid, APPLE_TEAM_ID: team } = env;
    const pem =
      typeof env.APPLE_PRIVATE_KEY === "string" && env.APPLE_PRIVATE_KEY.trim().replaceAll("\\n", "\n");
    if (
      present(id) &&
      validTeamOrKeyId(kid) &&
      validTeamOrKeyId(team) &&
      pem &&
      /^-----BEGIN PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PRIVATE KEY-----$/.test(pem)
    ) {
      return {
        id,
        async secret() {
          const key = await importPKCS8(pem, "ES256");
          const now = Math.floor(Date.now() / 1000);
          return new SignJWT()
            .setProtectedHeader({ alg: "ES256", kid })
            .setIssuer(team)
            .setSubject(id)
            .setAudience(providers.apple.issuer)
            .setIssuedAt(now)
            .setExpirationTime(now + 300)
            .sign(key);
        },
      };
    }
  }
  return undefined;
}

export function configured(env: Bindings, provider: Provider): boolean {
  return !!credentials(env, provider);
}

export async function authorize(env: Bindings, provider: Provider, input: Challenge & { state: string }) {
  const client = credentials(env, provider);
  if (!client) throw new Error("Missing sign-in configuration.");
  const query = new URLSearchParams({
    client_id: client.id,
    redirect_uri: input.callback,
    response_type: "code",
    state: input.state,
    nonce: input.nonce,
  });
  if (provider === "google") {
    query.set("scope", "openid email");
    query.set("prompt", "select_account");
    query.set("code_challenge", await digest(input.verifier));
    query.set("code_challenge_method", "S256");
  } else {
    query.set("scope", "email");
    query.set("response_mode", "form_post");
  }
  return providers[provider].authorize + "?" + query;
}

async function bounded(response: Response) {
  if (response.status !== 200) throw new Error("Sign-in provider unavailable.");
  return readText(response, 65536);
}

// Only public verification keys are cached. Keep each transport and issuer
// separate, and let jose refresh the set on expiry or key rotation.
type KeySets = Partial<Record<Provider, ReturnType<typeof createRemoteJWKSet>>>;
const cache = new WeakMap<typeof fetch, KeySets>();
function signingKeys(provider: Provider, request: typeof fetch) {
  let sets = cache.get(request);
  if (!sets) cache.set(request, (sets = {}));
  return (sets[provider] ??= createRemoteJWKSet(new URL(providers[provider].keys), {
    [customFetch]: async (url, init) => new Response(await bounded(await request(url, init))),
  }));
}

const tokenResponse = z.object({ id_token: z.string().min(1).max(16384), error: z.never().optional() });
const mailbox = z.email().max(254).toLowerCase();
const subject = z.string().regex(/^[!-~]{1,255}$/);

export async function exchange(
  env: Bindings,
  provider: Provider,
  input: Challenge & { code: string },
  request: typeof fetch,
): Promise<Identity> {
  const client = credentials(env, provider);
  if (!client) throw new Error("Missing sign-in configuration.");
  const endpoints = providers[provider];
  const body = new URLSearchParams({
    client_id: client.id,
    client_secret: await client.secret(),
    redirect_uri: input.callback,
    grant_type: "authorization_code",
    code: input.code,
  });
  if (provider === "google") body.set("code_verifier", input.verifier);
  const response = await request(endpoints.token, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  const { id_token } = tokenResponse.parse(JSON.parse(await bounded(response)));
  const { payload, protectedHeader } = await jwtVerify(id_token, signingKeys(provider, request), {
    algorithms: ["RS256"],
    issuer: endpoints.issuer,
    audience: client.id,
    requiredClaims: ["exp", "nonce", "sub"],
    maxTokenAge: 600,
  });
  // jose accepts a matching member of an audience list. These web clients
  // accept only their own audience and no other authorized party.
  if (
    !protectedHeader.kid ||
    payload.aud !== client.id ||
    (payload.azp !== undefined && payload.azp !== client.id) ||
    payload.nonce !== input.nonce ||
    !Number.isSafeInteger(payload.exp) ||
    !Number.isSafeInteger(payload.iat)
  )
    throw new Error("Invalid sign-in token.");

  const id = subject.parse(payload.sub);
  const verified =
    payload.email_verified === true || (provider === "apple" && payload.email_verified === "true");
  const email = verified && mailbox.safeParse(payload.email).data;
  if (!email) return { subject: id, authoritative: false };

  // A provider can attest to an account while no longer controlling its
  // third-party mailbox. Only hosted addresses can prove an invitation.
  const domain = email.split("@")[1];
  const authoritative =
    provider === "google"
      ? domain === "gmail.com" || (typeof payload.hd === "string" && payload.hd.toLowerCase() === domain)
      : ["icloud.com", "me.com", "mac.com"].includes(domain) &&
        (payload.is_private_email === undefined ||
          payload.is_private_email === false ||
          payload.is_private_email === "false");
  return { subject: id, email, authoritative };
}
