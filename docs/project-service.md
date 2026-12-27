# Project service operations and data inventory

SloopWorks LLC is the data controller. The planner and project API run on a Cloudflare Worker with a dedicated D1 database called `landform-projects`. The public demo includes the bundled study, local calculations, saved review and video tours. Live provider requests and private projects require a current invitation and authenticated session. Your device can still open exported offline studies. Use only data you can store and share with your collaborators.

## What is saved

| Data | Storage and access | Lifetime |
| --- | --- | --- |
| Invitations | Worker secret with verified sign-in aliases for one private subject per person. An email-only account has an opaque ID and a generated public handle. No login address goes in profiles, application logs, public assets or the headset. | Until the operator removes the grant |
| Confirmation codes | Cloudflare Email Sending delivers the requested code. D1 stores a random challenge, keyed digests, creation time and attempt count. | Valid for ten minutes, up to five tries. An automatic job erases expired proofs and removes reservations older than a day every fifteen minutes. |
| Beta waitlist | SloopWorks collects verified email, consent version and timestamps in a separate database for beta contact only. Confirmation does not grant a session. | Unconfirmed requests expire within 25 hours. Confirmed addresses stay until removal or beta end. Contact support@sloopworks.com to leave. |
| GitHub numeric ID and initial username | D1 profile with a random Landform ID and unique handle. The GitHub ID stays server-side. No repository installation or email permission is needed. | Persistent account. Renaming a GitHub account cannot transfer access to someone else. |
| Display name, color, units | D1. Collaborators see the display name and color. Owners also see member handles. | Until changed. The browser also remembers its unit preference. |
| Google and Apple | The Worker verifies a signed identity token. Explicit connections store the provider name, a digest of its subject scoped to the invitation revision, a revision digest and the internal profile ID. Direct mailbox matches create no connection. | Until disconnection, profile deletion or invitation rotation. Cleanup runs every 15 minutes. |
| Pending provider sign-in | D1 stores a one-use digest, local destination, expiry and, for connection attempts, the initiating session digest. The Apple connection return briefly holds a verified subject digest. | Ten minutes for a callback and up to one minute for the Apple connection to finish. |
| Sign-in secrets | Worker secrets for GitHub, Google and Apple. The Worker exchanges the code, verifies identity and discards provider tokens. Session and pairing tokens are hashed in D1. | OAuth cookie 10 minutes, browser session 14 days, pairing code 5 minutes and paired headset 12 hours or until revoked. The headset holds the token in memory. |
| Saved property | D1 project, named access list and chunked editable snapshot and display scene. Property location, boundary, survey, imagery when available, plan and trace inputs, layer choices, field designs, landscape edits and notes can identify a place. | Explicit saves replace the current revision. Owner deletion removes the project and its related rows. Downloads, copies and provider backups have separate lifetimes. |
| Shared pins and paths | D1 with author ID, label, geometry and color. Project participants see the author's current display name. | Until an authorized deletion or project removal. A copy starts with its own empty session. |
| Presence | D1 with session ID, participant ID and optional pointer in survey coordinates. A point placed using device location may reveal a physical location. | Visible for up to 35 seconds after a heartbeat. Leave, membership removal and sign-out remove the relevant row. Expired rows, unused pairing codes and expired sessions are cleared every 15 minutes or on later activity. |

Cloudflare processes network requests. Rate limiting uses the connecting address for sign-in and pairing and the account ID for authenticated writes. No location or credential logging is implemented in the service. Keep log collection and tracing of request bodies, cookies, OAuth query strings and private project paths disabled. External public map and analysis providers are separate from this service. See the [source overview](../README.md#terrain-imagery-and-place-search).

Local well records, subsurface logs, local atlas imports, camera images, room meshes and headset transforms are excluded from shared saves. Saving a study explicitly includes its selected survey, including an imported DEM. Live web data layers can be fetched again when opened. The saved scene includes available vector overlays for independent headset toggles. Where available, it also contains modelled canopy samples and building volumes within the property, plus representative soil horizon notes from mapped units. The Quest microphone is opt-in, on-device and separate from the service. No audio, raw speech or command history is uploaded. No server-side permission can recall an already downloaded copy. Do not use this demo to store sensitive locations or regulated information. Account erasure is an operator task. Verify identity and ownership, manage owned projects and any shared annotations before removing the profile. No self-service account deletion is provided in this release.

## Manage beta access

Keep a single private JSON array outside the checkout. Keep subjects stable across changes. A subject is the verified numeric GitHub ID in string form or `email:` followed by a fresh random UUID for an email-only account. Each row has an `emails` array of personally controlled delivery addresses. Use the first entry as the primary mailbox. An optional `lookupOnly` array identifies historical or shared aliases. These can start sign-in, but codes always go to the primary mailbox and count against its limits. Example using a fictional identity and reserved address.

```json
[{"subject":"email:00000000-0000-4000-8000-000000000001","emails":["member@example.test"]}]
```

Only include mailboxes still controlled by that person in `emails`. Addresses are trimmed and lowercased. Plus signs and dots stay significant. An alias cannot occur twice. A profile handle, client flag, project link or waitlist row cannot grant access. Project permissions are checked separately.

Use Node 24 with the intended Cloudflare account. After reviewing the entire list, update both Worker secrets together. Do not print the output, paste the addresses into a command or enable shell tracing.

```sh
set -o pipefail
node scripts/invitation-secrets.mjs < "$HOME/.config/landform-planner/invitations.json" | npx wrangler secret bulk -c .wrangler.landform.json
```

This rotates the email key and signs everyone out, including paired headsets. It also invalidates connected Google and Apple identities, unfinished links and pending codes. Members can sign back in with their invitation and reconnect from Profile. Removing a subject leaves its saved projects intact. To close access entirely, remove `LANDFORM_INVITES`. Invalid or absent invitations leave the hosted site in demo mode. Recheck anonymous denial, invited sign-in and headset pairing after changes. Never restore an earlier allowlist when reverting a code release.

Sign-in requests are limited by source and by a single D1 reservation per mailbox per minute, six per mailbox and 25 total per rolling day. Unknown addresses receive the same browser response and no message. Verify the `EMAIL` sender binding against the dedicated sign-in domain. Code delivery and waitlist reservations have separate budgets. The optional desktop companion still uses its operator’s own provider credentials and explicit review. The hosted service holds no model key.

## Run and deploy

1. Use Node 24, `npm ci`, `npm run db:local` and `npm run dev`. Use `npm run test:projects` for isolated sign-in, ACL, scene, browser and cross-device contract tests. Use separate GitHub credentials and callback URLs for a development environment. Keep them in the ignored `.dev.vars` file.
2. Choose the correct Cloudflare account. Create the D1 database once with `npx wrangler d1 create landform-projects --no-update-config` or reuse the existing database. Copy `wrangler.jsonc` to the ignored `.wrangler.landform.json` and set `d1_databases[0].database_id` in that copy to the actual database UUID. Refresh the copy after configuration changes. Keep the public configuration free of installation IDs.
3. Run `npx wrangler d1 migrations apply landform-projects --remote -c .wrangler.landform.json`. Use additive migrations. Confirm the application and database both point to the intended environment.
4. Register a [GitHub App under the organization](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). Use the exact site HTTPS origin and append `/api/v1/callback` for the callback. Use no repository or organization permissions and disable webhooks. Configure `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` with `npx wrangler secret put NAME -c .wrangler.landform.json`. Never put secrets into static assets, source files, shell history or the Android package.
5. Configure the invitations and sender as described above. To enable Google or Apple, follow the provider setup below. Apply migration `0003_provider_signin.sql` before serving this build, even if both providers are off. Keep `LOCAL_TERRAIN` off in production. Run `npm run check:cloudflare`. After authorization deploy with `npx wrangler deploy -c .wrangler.landform.json`. Verify `GET /api/v1/me` reports the expected login availability and `GET /api/v1/projects` rejects anonymous access. Exercise sign-in, save, a second account, removal, headset unpairing, sign-out and the anonymous map. A successful redirect alone cannot prove an OAuth login. To roll back, use a version that enforces the same access boundaries and retain the additive tables.
6. Check [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) and usage. The API caps a save at 16 MiB, scenes at 6 MiB, owned properties at 12 and additional members at 24. Polling is limited to active sessions. Each user writes presence about five times per minute, so measure write and read volume before expanding. No paid model, streaming server or extra object store is required.

## Configure Google and Apple

Set up each provider independently for the intended organization and environment. Use an HTTPS origin registered with the provider. The production return URLs for the public Worker are below. Use separate credentials and exact return URLs for a development host.

| Provider | Authorized return URL | Worker secrets |
| --- | --- | --- |
| Google | `https://landform-planner-explorer.patjackson52.workers.dev/api/v1/callback/google` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Apple | `https://landform-planner-explorer.patjackson52.workers.dev/api/v1/callback/apple` | `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` |

1. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), select the SloopWorks project for Landform. Configure the brand, support contact and audience for the invited users. For a testing audience, add the intended testers. Create a [web application OAuth client](https://developers.google.com/identity/openid-connect/openid-connect) and register the exact return URL. Only `openid email` is requested. Google uses a code with S256 PKCE.
2. In [Apple Developer](https://developer.apple.com/account/resources/identifiers/list), select the SloopWorks team. Confirm that the related App Store app meets [Apple’s web prerequisites](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple). Register a [Services ID](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple-for-the-web/) for Landform and associate the eligible primary App ID, the hostname without scheme or path, and the exact HTTPS return URL. Use that Services ID as `APPLE_CLIENT_ID`. Create a [Sign in with Apple private key](https://developer.apple.com/help/account/capabilities/create-a-sign-in-with-apple-private-key/) for the same primary App ID. Save its PKCS#8 PEM privately, along with the team and key identifiers. The Worker signs a five-minute client secret for each exchange. Apple uses `form_post` and the email scope.
3. Configure only the provider secrets above in a private JSON object outside the checkout. Store the full Apple PEM as a JSON string with escaped line breaks. Use the correct Cloudflare account and private configuration. After deployment authorization, pipe the file to `npx wrangler secret bulk -c .wrangler.landform.json < "$HOME/.config/landform-planner/providers.json"`. Secret changes can release a new Worker version. Never put provider credentials in the browser, repository, shell arguments or application logs. Removing a required secret disables that method. Existing connections can still be disconnected. Rotate invitations if sessions must also end.
4. Check `GET /api/v1/me` as a guest. Enabled methods advertise `googleLoginEnabled` and `appleLoginEnabled`. A flag confirms configuration presence only. With an invited account, verify a real callback, compare the handle and saved projects with an email sign-in, connect an alternate identity, sign out, return with that identity and disconnect. Check cancellation, a nonmember and a private browser. Verify the demo still works without provider access.

### How account matching works

The Worker validates issuer, signature, audience, authorized party when present, time, subject and nonce. It binds each one-time state to the initiating browser, provider, return origin and current invitations. Only the short-lived Apple flow cookie uses `SameSite=None`. A connection requires the original web session again after Apple’s POST. Provider tokens, form-supplied names and addresses never reach the planner or headset.

A verified personal invitation address may prove access on each sign-in. The Worker accepts [Google-hosted mailboxes](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token) at Gmail or with a matching Workspace domain and Apple-hosted addresses at icloud.com, me.com or mac.com. A relay, third-party mailbox or missing email requires an explicit connection from an invited web session. Shared and historical aliases cannot grant access. The same identity cannot be connected to two profiles, and a conflicting invitation blocks the connection. Project roles remain independent.

Run `npm run build` and `node --test tests/oidc.test.mjs tests/provider-login.test.mjs tests/browser/provider-{login,worker}.test.mjs` for synthetic signed tokens, disposable D1, cross-site cookies and browser journeys. These tests make no live provider requests.

## Verify the shared session

Run `npm run test:collaboration` from the repository root with [the Quest build prerequisites](quest.md#build-and-verify). The test bundles the Worker API, applies the migrations to a disposable Miniflare D1 database and uses two Chromium profiles with different viewport sizes. It opens the actual Quest Java room client on a host JVM. A local responder supplies fictional GitHub identities. The test uses private pipes for the headset transport. It does not use a live provider, access a public account or require a headset.

An owner saves a map, the second account approves pairing from a phone viewport, and the headset starts with no access. The owner grants editor access and shares a web pin. The test checks that the Java client sees the aerial, peer and pin, shares a line back and clears the scene after removal. Validate the real provider and headset rendering separately.

## Client contract

Requests use JSON under `/api/v1` except for browser OAuth navigation and form submissions. Web account and project writes require the site's Origin and a secure HttpOnly cookie. Native calls use a short-lived bearer from pairing. A device can list projects, fetch scenes, join rooms and edit marks within its account role. Profile updates, access management, pairing approval, project saves and deletion require a browser session. See [the role matrix](workspace.md).

| Routes | Purpose |
| --- | --- |
| `POST email/start`, `POST email/verify` | Same-origin browser challenge and single-use verification |
| `GET login`, `GET callback`, `GET/PATCH me`, `POST logout` | GitHub identity with state and PKCE, profile and session lifecycle |
| `GET login/{provider}`, `GET callback/google`, `POST callback/apple` | Google or Apple sign-in. Only Apple’s callback accepts a cross-site URL-encoded form. |
| `POST link/{provider}`, `GET link/apple/finish`, `POST unlink/{provider}` | Start a connection from Profile, finish an Apple return with the original session, or remove a connection and revoke other sessions and pending pairing approvals. |
| `POST pair/start`, `POST pair/approve`, `POST pair/poll`, `POST unpair` | Request a code, confirm on another device, redeem once and revoke all headsets |
| `GET/POST projects`, `GET/PUT/DELETE projects/{id}` | List, save, reopen or remove. PUT and DELETE require the current revision. |
| `GET projects/{id}/scene` | A bounded [portable scene](../shared/scene.schema.json) in survey feet |
| `GET/PUT projects/{id}/members`, `DELETE projects/{id}/members/{person}` | Grant or change a role using a handle, revoke using the immutable ID |
| `GET/POST/DELETE projects/{id}/room` | Poll, send a heartbeat or leave. The room includes the current role, revision, participants and marks. |
| `POST projects/{id}/annotations`, `DELETE projects/{id}/annotations/{mark}` | Add an [idempotent mark](../shared/annotation.schema.json) at a revision or remove it. Editors can remove their own marks. |

A project locks its survey frame on first save. A boundary can change within the same frame. A new survey requires a separate project so pointers and shared marks retain their physical meaning. Writes use a revision guard and a single D1 batch for both payloads. HTTP 409 leaves the local draft intact. Access checks run again during writes. The Worker returns private, noncacheable responses and never serves a project from a public static path.
