-- Uploads start private to a single account. The optional project and revision
-- scope them to one current property, or both are NULL for a first save.
-- A NULL digest means that the R2 write has not completed.
CREATE TABLE project_media (
  id TEXT PRIMARY KEY,
  object_key TEXT NOT NULL UNIQUE,
  uploader TEXT NOT NULL REFERENCES profiles(id),
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes>0),
  digest TEXT,
  project TEXT REFERENCES projects(id) ON DELETE CASCADE,
  revision INTEGER,
  mark TEXT,
  expires INTEGER,
  CHECK((mark IS NULL AND expires IS NOT NULL) OR
        (mark IS NOT NULL AND project IS NOT NULL AND expires IS NULL AND digest IS NOT NULL)),
  FOREIGN KEY (project,mark) REFERENCES annotations(project,id) ON DELETE CASCADE
);
CREATE INDEX media_by_mark ON project_media(project,mark);
CREATE INDEX media_pending ON project_media(uploader,expires) WHERE mark IS NULL;
CREATE INDEX media_expiry ON project_media(expires) WHERE expires IS NOT NULL;

-- The Worker checks every file's size, type, scope, owner, expiry and quota in
-- the statement that writes the item. Only successful writes run these triggers.
CREATE TRIGGER attach_created_media AFTER INSERT ON annotations WHEN NEW.media IS NOT NULL BEGIN
  UPDATE project_media SET project=NEW.project, mark=NEW.id, expires=NULL
    WHERE mark IS NULL AND id IN (SELECT json_extract(value,'$.fileId') FROM json_each(NEW.media));
END;
CREATE TRIGGER replace_mark_media AFTER UPDATE OF media ON annotations BEGIN
  DELETE FROM project_media WHERE project=OLD.project AND mark=OLD.id
    AND id NOT IN (SELECT json_extract(value,'$.fileId') FROM json_each(NEW.media)
                   WHERE json_extract(value,'$.fileId') IS NOT NULL);
  UPDATE project_media SET project=NEW.project, mark=NEW.id, expires=NULL
    WHERE mark IS NULL AND id IN (SELECT json_extract(value,'$.fileId') FROM json_each(NEW.media));
END;

-- Keep old URLs from resolving to a replacement in this property. The private
-- object key is a separate per-upload UUID so cleanup cannot delete a retry.
CREATE TABLE retired_media (
  project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  PRIMARY KEY (project,id)
) WITHOUT ROWID;
CREATE TABLE media_cleanup (object_key TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TRIGGER remove_project_media AFTER DELETE ON project_media BEGIN
  INSERT OR IGNORE INTO media_cleanup(object_key) VALUES(OLD.object_key);
  INSERT OR IGNORE INTO retired_media(project,id)
    SELECT OLD.project,OLD.id WHERE OLD.mark IS NOT NULL AND EXISTS(SELECT 1 FROM projects WHERE id=OLD.project);
END;
