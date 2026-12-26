# Project service operations and data inventory

The app is an early collaborative planning tool. Its signed-in service runs in the same Cloudflare Worker as the map, using a D1 database called `landform-projects`. Anonymous maps, file imports and the Quest demo remain available with sign-in turned off. Only use study data you can store and share with your intended collaborators.

## What is saved

| Data | Storage and access | Lifetime |
| --- | --- | --- |
| GitHub numeric ID and initial username | D1 profile with a random Landform ID and unique handle. The GitHub ID stays server-side. No repository installation or email permission is needed. | Persistent account. Renaming a GitHub account cannot transfer access to someone else. |
| Display name, color, units | D1. Collaborators see the display name and color. Owners also see member handles. | Until changed. The browser also remembers its unit preference. |
| Sign-in secrets | Worker secrets for the GitHub client. The Worker exchanges the code, reads the authenticated identity and discards the GitHub token. Session and pairing tokens are hashed in D1. | OAuth cookie 10 minutes, browser session 14 days, pairing code 5 minutes and paired headset 12 hours or until revoked. The headset holds the token in memory. |
| Saved property | D1 project, named access list and chunked editable snapshot and display scene. Property location, boundary, survey, imagery when available, plan and trace inputs, layer choices, field designs, landscape edits and notes can identify a place. | Explicit saves replace the current revision. Owner deletion removes the project and its related rows. Downloads, copies and provider backups have separate lifetimes. |
| Shared pins and paths | D1 with author ID, label, geometry and color. Project participants see the author's current display name. | Until an authorized deletion or project removal. A copy starts with its own empty session. |
| Presence | D1 with session ID, participant ID and optional pointer in survey coordinates. A point placed using device location may reveal a physical location. | Visible for up to 35 seconds after a heartbeat. Leave, membership removal and sign-out remove the relevant row. Expired rows, unused pairing codes and expired sessions are cleared every 15 minutes or on later activity. |

Cloudflare processes network requests. Rate limiting uses the connecting address for sign-in and pairing and the account ID for authenticated writes. No location or credential logging is implemented in the service. Keep log collection and tracing of request bodies, cookies, OAuth query strings and private project paths disabled. External public map and analysis providers are separate from this service. See the [source overview](../README.md#terrain-imagery-and-place-search).

Local well records, subsurface logs, local atlas imports, camera images, room meshes and headset transforms are excluded from shared saves. Saving a study explicitly includes its selected survey, including an imported DEM. Live web data layers can be fetched again when opened. The saved scene includes available vector overlays for independent headset toggles. Where available, it also contains modelled canopy samples and building volumes within the property, plus representative soil horizon notes from mapped units. The Quest microphone is opt-in, on-device and separate from the service. No audio, raw speech or command history is uploaded. No server-side permission can recall an already downloaded copy. Do not use this demo to store sensitive locations or regulated information. Account erasure is an operator task. Verify identity and ownership, manage owned projects and any shared annotations before removing the profile. No self-service account deletion is provided in this release.

## Run and deploy

1. Use Node 24, `npm ci`, `npm run db:local` and `npm run dev`. Use `npm run test:projects` for isolated sign-in, ACL, scene, browser and cross-device contract tests. Use separate GitHub credentials and callback URLs for a development environment. Keep them in the ignored `.dev.vars` file.
2. Choose the correct Cloudflare account. Create the D1 database once with `npx wrangler d1 create landform-projects --no-update-config` or reuse the existing database. Copy `wrangler.jsonc` to the ignored `.wrangler.landform.json` and set `d1_databases[0].database_id` in that copy to the actual database UUID. Refresh the copy after configuration changes. Keep the public configuration free of installation IDs.
3. Run `npx wrangler d1 migrations apply landform-projects --remote -c .wrangler.landform.json`. Use additive migrations. Confirm the application and database both point to the intended environment.
4. Register a [GitHub App under the organization](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). Use the exact site HTTPS origin and append `/api/v1/callback` for the callback. Use no repository or organization permissions and disable webhooks. Configure `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` with `npx wrangler secret put NAME -c .wrangler.landform.json`. Never put secrets into static assets, source files, shell history or the Android package.
5. Run `npm run check:cloudflare`. After authorization deploy with `npx wrangler deploy -c .wrangler.landform.json`. Verify `GET /api/v1/me` reports the expected login availability and `GET /api/v1/projects` rejects anonymous access. Exercise sign-in, save, a second account, removal, headset unpairing, sign-out and the anonymous map. A successful redirect alone cannot prove an OAuth login. To roll back, restore the prior Worker version while retaining the additive tables.
6. Check [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) and usage. The API caps a save at 16 MiB, scenes at 6 MiB, owned properties at 12 and additional members at 24. Polling is limited to active sessions. Each user writes presence about five times per minute, so measure write and read volume before expanding. No paid model, streaming server or extra object store is required.

## Verify the shared session

Run `npm run test:collaboration` from the repository root with [the Quest build prerequisites](quest.md#build-and-verify). The test bundles the Worker API, applies the migrations to a disposable Miniflare D1 database and uses two Chromium profiles with different viewport sizes. It opens the actual Quest Java room client on a host JVM. A local responder supplies fictional GitHub identities. The test uses private pipes for the headset transport. It does not use a live provider, access a public account or require a headset.

An owner saves a map, the second account approves pairing from a phone viewport, and the headset starts with no access. The owner grants editor access and shares a web pin. The test checks that the Java client sees the aerial, peer and pin, shares a line back and clears the scene after removal. Validate the real provider and headset rendering separately.

## Client contract

Requests use JSON under `/api/v1`. Web writes require the site's Origin and a secure HttpOnly cookie. Native calls use a short-lived bearer from pairing. A device can list projects, fetch scenes, join rooms and edit marks within its account role. Profile updates, access management, pairing approval, project saves and deletion require a browser session. See [the role matrix](workspace.md).

| Routes | Purpose |
| --- | --- |
| `GET login`, `GET callback`, `GET/PATCH me`, `POST logout` | GitHub identity with state and PKCE, profile and session lifecycle |
| `POST pair/start`, `POST pair/approve`, `POST pair/poll`, `POST unpair` | Request a code, confirm on another device, redeem once and revoke all headsets |
| `GET/POST projects`, `GET/PUT/DELETE projects/{id}` | List, save, reopen or remove. PUT and DELETE require the current revision. |
| `GET projects/{id}/scene` | A bounded [portable scene](../shared/scene.schema.json) in survey feet |
| `GET/PUT projects/{id}/members`, `DELETE projects/{id}/members/{person}` | Grant or change a role using a handle, revoke using the immutable ID |
| `GET/POST/DELETE projects/{id}/room` | Poll, send a heartbeat or leave. The room includes the current role, revision, participants and marks. |
| `POST projects/{id}/annotations`, `DELETE projects/{id}/annotations/{mark}` | Add an [idempotent mark](../shared/annotation.schema.json) at a revision or remove it. Editors can remove their own marks. |

A project locks its survey frame on first save. A boundary can change within the same frame. A new survey requires a separate project so pointers and shared marks retain their physical meaning. Writes use a revision guard and a single D1 batch for both payloads. HTTP 409 leaves the local draft intact. Access checks run again during writes. The Worker returns private, noncacheable responses and never serves a project from a public static path.
