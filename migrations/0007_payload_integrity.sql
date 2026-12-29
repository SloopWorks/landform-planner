-- Explicitly mark only rows present at migration as legacy. A new insert
-- omitting the marker must still require a manifest. Full saves replace the
-- generation, which remains fixed across metadata-only project revisions.
ALTER TABLE projects ADD COLUMN payload_revision INTEGER NOT NULL DEFAULT 1
  CHECK(payload_revision >= 0 AND payload_revision <= revision);
ALTER TABLE projects ADD COLUMN payload_manifest TEXT
  CHECK(payload_manifest IS NULL OR length(CAST(payload_manifest AS BLOB)) <= 512);
UPDATE projects SET payload_revision=0;

-- A missing manifest must never turn a verified save back into a legacy one.
CREATE TRIGGER require_payload_revision BEFORE UPDATE OF payload_revision ON projects
  WHEN NEW.payload_revision < OLD.payload_revision BEGIN
  SELECT RAISE(ABORT,'Invalid payload revision');
END;
