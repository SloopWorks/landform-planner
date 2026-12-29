# ADR-004 · Verify the current project snapshot and scene together on save

**Accepted · December 28, 2026**

## Decision

Keep the editable snapshot and portable scene in D1. Each full save commits both sets of chunks and a private integrity manifest in one batch guarded by write access and project revision. The payload generation is the project revision at that full save. Renaming a property advances its project revision while leaving the payload generation unchanged. The separate [room version](../../migrations/0006_room_version.sql) tracks changes to layers, marks and their authors' display names.

The [manifest](../../worker/platform/payloads.ts) records each representation's part count, UTF-8 byte length and SHA-256 digest scoped to the property, generation and representation. Verify the requested representation on read and both before a full replacement. Keep digests inside the Worker.

## Why

Valid JSON can still belong to another property or an older save. Schema checks alone miss that substitution. Using the latest project revision for every digest would require rehashing an unchanged survey on each rename. A separate generation preserves the link to the saved bytes without charging metadata edits for that work.

The scene can simplify the terrain for display. Fetching the source again can yield a different survey. Neither provides a faithful recovery copy. Retaining every past revision would expand storage and the lifetime of private property data. This decision covers the current pair only.

## Consequences and checks

- Full replacements pay for reading both earlier representations. A failed integrity check gets one reread with fresh membership and revision checks. Persistent damage returns HTTP 503 and leaves the data intact. Recovery requires a matching authorized copy or reimport into a new property.
- Strict version 1 readers need the original snapshot shape. New readers request optional evidence on the project GET. The Worker checks the stored bytes before tailoring the response and rejects replacements that would silently drop protected evidence with HTTP 409. The headset scene protocol stays unchanged.
- [Migration 0007](../../migrations/0007_payload_integrity.sql) marks existing rows with generation zero and a null manifest. They retain ordering, size and schema checks until a full save upgrades them. A missing manifest on a newer generation is an error. An old writer could replace chunks without updating the manifest, so follow the [save pause, migration and rollback procedure](../project-service.md#payload-integrity-and-recovery) and retain a compatible writer on rollback.

Exercise [legacy upgrade, interrupted writes, valid but altered content, concurrent edits and revocation](../../tests/platform.test.mjs) against isolated data. Check both snapshot shapes and the independent scene read.
