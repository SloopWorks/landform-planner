# Working on Landform Planner

This repository is public. Work on a branch, inspect existing changes and preserve local work. Keep real properties, private exports, geocoder results, credentials, account IDs, device identifiers, keystores and logs out of version control. Only the already published Transou example is approved for use as a real demo property. Use fictional people and synthetic test data.

Read README.md and [the platform plan](docs/platform-plan.md) first. For evidence selection and land-use questions use the read-only `land_steward` specialist in `.codex/agents/land-steward.toml`. Check primary publishers, coverage, dates, license and datum. Unknown elevation, permeability or water depth stays unknown. Separate observed, derived and proposed features. Keep field placement advisory.

- `shared/` owns the wire format. Update runtime validators, examples and cross-client tests together. Never silently change the axes, unit, origin, no-data or schema version.
- `landscape/` contains typed browser features. Keep planning computations and extraction in one place. Build the vendor bundle with `npm run build`. Do not edit generated assets.
- `worker/` owns authentication and authorization. Scope every read and write on the server, bind mutations to the current role and revision, and keep secrets server-side. Use additive D1 migrations. Never add a production test sign-in.
- `quest/` owns Android, OpenXR, passthrough, controller interaction and rendering. Keep networking and data parsing off the frame loop. Offline mode must work without an account. Never capture room imagery for collaboration.
- `explorations/` contains research and proposals. Document shipped behavior and constraints in `docs/`. Update this guide with changes to boundaries or verification.

Use Node 24, `npm ci`, `npm run typecheck`, `npm test`, `npm run check:cloudflare`, `npm run test:browser` and `git diff --check`. Test private projects with isolated local D1, including nonmember, viewer, editor, stale revision and revocation cases. Run `npm run schema` after changing scene or annotation validators. Run `npm run test:projects` for shared-client and Worker changes. Use [the service guide](docs/project-service.md) for D1 migrations and retention. Run the native checks in [the Quest guide](docs/quest.md) for headset changes. Verify actual hardware separately from host tests. Report missing coverage explicitly. Only publish, deploy, or install with task authorization.
