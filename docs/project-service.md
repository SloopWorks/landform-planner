# Project service operations and data inventory

SloopWorks LLC is the data controller. The planner and project API run on a Cloudflare Worker with a dedicated D1 database called `landform-projects`. The public demo includes the bundled study, local calculations, saved review and video tours. Live provider requests and private projects require a current invitation and authenticated session. Your device can still open exported offline studies. Use only data you can store and share with your collaborators.

## What is saved

| Data | Storage and access | Lifetime |
| --- | --- | --- |
| [Invited feedback](feedback.md) | The private SWIP service stores the reviewed note, optional manual PNG, labels, build, channel and random receipt in dedicated EU D1 and R2. A named studio administrator may open the evidence on demand. Shipyard gets the labels, intake time and receipt. Only a fixed reproduction task reaches the runner. | Access for seven days. Daily removal by day eight. Remove live private references and replay digests after 55 days. Purge remaining recovery copies within 90 days of the original submission or earlier on verified deletion. |
| Feedback form protection | The Worker derives a session and build grant and a separate per-user rate key. Neither is forwarded. Guests can preview locally. | Browser drops the grant on close. It is valid only with the original active session, invitation, secret and build. Rate window of one minute. |
| Invitations | Worker secret with verified sign-in aliases for one private subject per person. An email-only account has an opaque ID and a generated public handle. No login address goes in profiles, application logs, public assets or the headset. | Until the operator removes the grant |
| Confirmation codes | Cloudflare Email Sending delivers the requested code. D1 stores a random challenge, keyed digests, creation time and attempt count. | Valid for ten minutes, up to five tries. An automatic job erases expired proofs and removes reservations older than a day every fifteen minutes. |
| Beta waitlist | SloopWorks collects verified email, consent version and timestamps in a separate database for beta contact only. Confirmation does not grant a session. | Unconfirmed requests expire within 25 hours. Confirmed addresses stay until removal or beta end. Contact support@sloopworks.com to leave. |
| GitHub numeric ID and initial username | D1 profile with a random Landform ID and unique handle. The GitHub ID stays server-side. No repository installation or email permission is needed. | Persistent account. Renaming a GitHub account cannot transfer access to someone else. |
| Display name, color, units | D1. Collaborators see the display name and color. Owners also see member handles. | Until changed. The browser also remembers its unit preference. |
| Google and Apple | The Worker verifies a signed identity token. Explicit connections store the provider name, a digest of its subject scoped to the invitation revision, a revision digest and the internal profile ID. Direct mailbox matches create no connection. | Until disconnection, profile deletion or invitation rotation. Cleanup runs every 15 minutes. |
| Pending provider sign-in | D1 stores a one-use digest, local destination, expiry and, for connection attempts, the initiating session digest. The Apple connection return briefly holds a verified subject digest. | Ten minutes for a callback and up to one minute for the Apple connection to finish. |
| Sign-in secrets | Worker secrets for GitHub, Google and Apple. The Worker exchanges the code, verifies identity and discards provider tokens. Session and pairing tokens are hashed in D1. | OAuth cookie 10 minutes, browser session 14 days, pairing code 5 minutes and paired headset 12 hours or until revoked. The headset holds the token in memory. |
| Saved property | D1 project, named access list and chunked editable snapshot and display scene. Property location, boundary, survey, imagery when available, plan and trace inputs, layer choices, field designs, landscape edits and notes can identify a place. | Explicit saves replace the current revision. Owner deletion removes the project and its related rows. Downloads, copies and provider backups have separate lifetimes. |
| Project layers and marks | D1 stores each layer name and each mark's title, color, points, optional Markdown note and up to three attachments, mixing HTTPS links and private file references. All property members see this data, author IDs and current display names. | Until an authorized edit, deletion or removal of the property. A new save can explicitly include local drawings. Copying a saved property leaves its shared marks behind. |
| Optional capture details | A private file reference can include the observation time, method of placement, GPS accuracy in metres and a camera bearing with its source. Raw device fixes and sensor streams are excluded. The shared mark geometry can identify a location. | Same membership and lifetime as the mark. A separate model batch stays in browser memory until cleared or the study ends. |
| Private mark files | A private R2 bucket holds the uploaded image or video. D1 records its file ID, storage key, uploader, media type, size, digest and scope. Room members receive the file ID, type, size and any included field details with the mark. No filename is sent. Files can contain embedded metadata such as location, dates and audio. | Only the uploader can attach a pending file within 24 hours. Access begins with a successful save and ends immediately on removal of the attachment, mark, membership or property. Physical deletion runs in batches every 15 minutes and retries after failures. |
| Deleted mark and file IDs | D1 retains only the property ID and the retired UUID to prevent delayed saves from restoring a deleted mark or old URLs from serving replacement files. The service omits these IDs from room responses. | Removed automatically when the owner deletes the property. |
| Presence | D1 with session ID, participant ID and optional pointer in survey coordinates. A point placed using device location may reveal a physical location. | Visible for up to 35 seconds after a heartbeat. Leave, membership removal and sign-out remove the relevant row. Expired rows, unused pairing codes and expired sessions are cleared every 15 minutes or on later activity. |

Cloudflare processes network requests. Rate limiting uses the connecting address for sign-in and pairing and the account ID for authenticated writes. No location or credential logging is implemented in the service. Keep log collection and tracing of request bodies, cookies, OAuth query strings and private project paths disabled. External public map and analysis providers are separate from this service. See the [source overview](../README.md#terrain-imagery-and-place-search).

Local well records, subsurface logs, local atlas imports, private survey and headset camera images, room meshes and headset transforms are excluded from shared saves. Saving a study explicitly includes its selected survey, including an imported DEM. Live web data layers can be fetched again when opened. The saved scene includes available vector overlays for independent headset toggles. Where available, it also contains modelled canopy samples and building volumes within the property, plus representative soil horizon notes from mapped units. The Quest microphone is opt-in, on-device and separate from the service. No microphone audio, raw speech or command history from Quest is uploaded. Separately, an image or video explicitly selected in the planner can be shared on a mark. Review it and remove any sensitive metadata before sharing. No server-side permission can recall an already downloaded copy. Do not use this demo to store sensitive locations or regulated information. Account erasure is an operator task. Verify identity and ownership, manage owned projects and any shared annotations and clear uploads still linked to the account before removing the profile. No self-service account deletion is provided in this release.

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
3. Before applying migration 0004 to a running service, deploy a compatible writer which names the seven original annotation columns explicitly. Run `npx wrangler d1 migrations apply landform-projects --remote -c .wrangler.landform.json`. Use additive migrations. Confirm the application, database and private file bucket all point to the intended environment. Follow the media setup below before releasing this version.
4. Register a [GitHub App under the organization](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). Use the exact site HTTPS origin and append `/api/v1/callback` for the callback. Use no repository or organization permissions and disable webhooks. Configure `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` with `npx wrangler secret put NAME -c .wrangler.landform.json`. Never put secrets into static assets, source files, shell history or the Android package.
5. Configure the invitations and sender as described above. To enable Google or Apple, follow the provider setup below. Apply migration `0003_provider_signin.sql` before serving this build, even if both providers are off. Keep `LOCAL_TERRAIN` off in production. Run `npm run check:cloudflare`. After authorization deploy with `npx wrangler deploy -c .wrangler.landform.json`. Verify `GET /api/v1/me` reports the expected login availability and `GET /api/v1/projects` rejects anonymous access. Exercise sign-in, save, a second account, removal, headset unpairing, sign-out and the anonymous map. A successful redirect alone cannot prove an OAuth login. To roll back, use a version that enforces the same access boundaries and retain the additive tables.
6. Check [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) and usage. The API caps a save at 16 MiB, scenes at 6 MiB, owned properties at 12 and additional members at 24. A visible browser tab reads an open property's layers about every 25 seconds. Joining a live session increases polling to about every four seconds and writes presence about five times per minute. Measure write volume and response sizes before expanding. Track private file storage and operation counts against the [R2 Standard allowance](https://developers.cloudflare.com/r2/pricing/). The per-account and property limits bound usage but cannot guarantee zero cost across a growing cohort.

Apply [migration 0004](../migrations/0004_project_layers.sql) before using project layers. It adds the layer catalog and nullable columns on annotations. Existing marks start in **General** at version 1. The earlier Worker used positional inserts into the old annotations table. Coordinate the migration with the Worker release and use an explicit column list for any rollback writer. Keep the new columns and tables intact.

Apply [migration 0006](../migrations/0006_room_version.sql) after 0005 and **before** releasing the conditional room handler. Existing properties start at counter zero. Layer and mark changes increment their property's counter in the same transaction. A display name change updates every property with work attributed to that author. Two author indexes support these lookups. Each affected property incurs an additional D1 row write.

Release the compatible Worker before browsers that write `proposedGrade`. For rollback, restore the previous browser before the previous Worker, whose strict validator rejects the new field on save. Keep the additive column, triggers and indexes. Earlier clients can still request full rooms and read the existing terrain caption.

### Private media setup and cleanup

Apply [migration 0005](../migrations/0005_project_media.sql) after 0004. It adds upload reservations, mark attachment and removal triggers, and a deletion queue. Existing links continue working. For an authorized production rollout, [create or reuse a private R2 Standard bucket](https://developers.cloudflare.com/r2/buckets/create-buckets/) named `landform-project-media` and confirm the [Worker binding](https://developers.cloudflare.com/r2/api/workers/workers-api-usage/) is `MEDIA`. Keep public access, public hostnames and CORS disabled. Use local emulation for development. When the binding is absent, ordinary marks and links remain available. Upload, playback and physical cleanup need the bucket.

The 15-minute scheduled job expires up to 500 abandoned reservations and removes up to 500 queued objects per run. A failed delete leaves its keys queued for the next run. Check scheduled failures and queue depth with `SELECT count(*) FROM media_cleanup` if cleanup falls behind. Retain the bucket binding and job on rollback while files or queued keys remain. Verify a synthetic upload, member playback, immediate denial after removal, and eventual deletion in the intended environment before expanding access.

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

Requests use JSON under `/api/v1` except for browser OAuth navigation, form submissions and binary file transfers. Web account and project writes require the site's Origin and a secure HttpOnly cookie. Native calls use a short-lived bearer from pairing. A device can list projects, fetch scenes, join rooms and edit marks within its account role. Profile updates, access management, pairing approval, project saves and deletion require a browser session. See [the role matrix](workspace.md).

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
| `GET/POST/DELETE projects/{id}/room` | Poll, send a heartbeat or leave. GET and POST support conditional reads. GET creates no presence. |
| `POST projects/{id}/layers`, `PUT/DELETE projects/{id}/layers/{layer}` | Browser owner creates, renames or removes an empty project layer. |
| `POST media/{fileId}` | Stage a private file from the signed-in browser on explicit submission. |
| `GET projects/{id}/media/{fileId}` | Stream an attached file or a single byte range to a current member. |
| `POST projects/{id}/annotations`, `PUT/DELETE projects/{id}/annotations/{mark}` | Add an [idempotent mark](../shared/annotation.schema.json), replace it or remove it. Editors can change their own marks. The owner can change any mark. |

Every successful room read returns the current role, map revision, participants and a `roomVersion` string. The first read includes both `layers` and `annotations`. While retaining those collections in memory for the same property and session, a client can send `?since=` with the URL-encoded version on a poll or heartbeat. A match returns `unchanged: true` and omits both arrays. A mismatch replaces both arrays, including empty ones. Always apply the current permissions and participants. Discard the version on errors, access loss, property switches or local changes to either collection. Older servers omit the version and return the collections on every request.

A project locks its survey frame on first save. A boundary can change within the same frame. A new survey requires a separate project so pointers and shared marks retain their physical meaning. Writes use a revision guard and a single D1 batch for both payloads. HTTP 409 leaves the local draft intact. Access checks run again during writes. The Worker returns private, noncacheable responses and never serves a project from a public static path.

### Project layers and marks

The existing project ID denotes the property and its access list. Up to 24 named layers share that access. **General** is permanent and implicit. Clients show the entire catalog initially and can filter it locally. Visibility never grants or removes access. A property can have 100 marks in total, each with one to 256 points.

Send `{revision, name}` to create a layer. A trimmed name is one to 60 characters and must be unique within the property. Create and rename return `{layer}` with the assigned UUID, name, author, authorId and version. Omit `layerId` to put a mark in General. A create request in survey feet could look like this.

```json
{
  "revision": 1,
  "id": "10000000-0000-4000-8000-000000000001",
  "label": "Check the gate",
  "color": "#147563",
  "points": [[12, 8, 4.5]],
  "note": "**Inspect** after rain",
  "media": [{ "kind": "image", "url": "https://field.example.test/gate.jpg" }]
}
```

The service accepts a note up to 2,000 characters and up to three references of kind `image`, `video` or `link`. Each URL is limited to 1,024 characters. Use a shareable HTTPS address with a domain name and no embedded credentials. Never paste a secret or a signed access link. The service stores the URL verbatim and never fetches it. A user opening a link or requesting a preview contacts the external host, whose access rules and retention apply independently.

Every change supplies the current property `revision`. PUT replaces the complete layer name or mark using its create fields plus its own current `version`. For marks, keep the ID equal to the path ID. Author identity comes from the original creation and survives an owner edit. DELETE sends `{revision, version}`. For compatibility, an empty DELETE can remove only a plain General mark at both revision 1 and version 1. Layer and mark edits advance the item's version independently of the map revision. After a conflict, reload the room and review the current item before retrying. Move marks out of a layer before deleting it.

If a mark's create response is lost, retry with the same UUID and identical content. The original author receives success while that version is unchanged and the property revision is current. An edit or deletion makes the original POST stale and returns HTTP 409. Create a separate mark with a fresh UUID to make a new proposal.

An initial `POST projects` may include `drafts` with `layers` and `annotations` arrays after explicit user selection. Each layer contains a lowercase UUID `id` and `name`. Each mark has its create fields except `revision`. All named destinations must appear in this same save. The authenticated account becomes the author. The Worker inserts the drawings in the same transaction as the new property. Later saves use the item routes separately. A proposed grade belongs to the editable snapshot and derived display scene, requires a fine survey and disables field placement on that scene.

### Attaching an image or video

1. After the user submits, generate a lowercase UUID and send the selected File or Blob as the raw body of `POST media/{fileId}`. The browser supplies its length. Use the matching `Content-Type` from `image/jpeg`, `image/png`, `image/webp`, `video/mp4` or `video/webm`. The Worker checks the container signature and streams bytes to storage. It performs no transcoding or full media decode. Playback depends on local codec support.
2. On a saved property, send both `X-Project-Id` and `X-Project-Revision` for the current editor or owner. Omit both only when preparing a first save. Each file can be up to 24 MiB. Pending files are limited to 300 files and 96 MiB per account. A property can have up to 96 MiB attached. Upload retries using the same account, scope, ID, type and exact bytes return `{"ok":true}` without overwriting a file.
3. Add a reference such as `{"kind":"image","fileId":"10000000-0000-4000-8000-000000000002","mime":"image/jpeg","bytes":8327}` to the mark's `media` array. The Worker verifies every reference, quota and access condition in the transaction that creates or updates the mark. An existing file can remain on that same mark. To replace it, select a new file with a fresh ID. A failed mark save leaves the previous mark intact. Reload the property after a conflict and reselect expired files or files staged against an older revision.
4. Request an attached file only after a user chooses to view it. Each request, including every video seek, checks membership. Responses are private and noncacheable. A valid single `Range` request returns 206. Invalid or multiple ranges return 416. Pending, detached and inaccessible files return 404 to signed-in callers.

The optional file field `field` carries a reviewed observation. `placement` is `map`, `mark` or `gps`. GPS requires `accuracyM` greater than zero and at most 25. `capturedAt` is optional Unix time in milliseconds. An optional `bearing` contains `degrees` (integer 0–359 clockwise from north) and `source` (`manual` or `compass`). Unknown attributes are rejected. These labels describe user observations, with no survey authority. No new storage binding or migration is required. Serve matching client and Worker builds.

Run `node --test tests/platform.test.mjs` for migration, full-capacity draft import, item conflicts, author, role, revocation, upload validation, byte ranges, quotas, expiry and deletion retries. It uses disposable SQLite databases and local Miniflare D1 and R2 with fictional data.
