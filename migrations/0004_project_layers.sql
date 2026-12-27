-- Every property has an implicit General layer. Existing annotations stay there.
CREATE TABLE project_layers (
  project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  author TEXT NOT NULL REFERENCES profiles(id),
  name TEXT COLLATE NOCASE NOT NULL,
  created INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (project,id),
  UNIQUE (project,name)
);
ALTER TABLE annotations ADD COLUMN layer_id TEXT;
ALTER TABLE annotations ADD COLUMN note TEXT;
ALTER TABLE annotations ADD COLUMN media TEXT;
ALTER TABLE annotations ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- A delayed create must never bring back a deleted mark or reuse version 1.
-- Keep only the property and UUID for the lifetime of this property.
CREATE TABLE retired_annotations (
  project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id TEXT COLLATE NOCASE NOT NULL,
  PRIMARY KEY (project,id)
) WITHOUT ROWID;
CREATE TRIGGER retire_annotation AFTER DELETE ON annotations BEGIN
  INSERT OR IGNORE INTO retired_annotations(project,id)
    SELECT OLD.project,OLD.id WHERE EXISTS(SELECT 1 FROM projects WHERE id=OLD.project);
END;
