-- Map revisions fence saves. This counter only tracks the two collections
-- sent by /room, including author names joined from the profile table.
ALTER TABLE projects ADD COLUMN room_version INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER room_mark_added AFTER INSERT ON annotations BEGIN
  UPDATE projects SET room_version=room_version+1 WHERE id=NEW.project;
END;
CREATE TRIGGER room_mark_changed AFTER UPDATE ON annotations BEGIN
  UPDATE projects SET room_version=room_version+1 WHERE id IN (OLD.project, NEW.project);
END;
CREATE TRIGGER room_mark_removed AFTER DELETE ON annotations BEGIN
  UPDATE projects SET room_version=room_version+1 WHERE id=OLD.project;
END;

CREATE TRIGGER room_layer_added AFTER INSERT ON project_layers BEGIN
  UPDATE projects SET room_version=room_version+1 WHERE id=NEW.project;
END;
CREATE TRIGGER room_layer_changed AFTER UPDATE ON project_layers BEGIN
  UPDATE projects SET room_version=room_version+1 WHERE id IN (OLD.project, NEW.project);
END;
CREATE TRIGGER room_layer_removed AFTER DELETE ON project_layers BEGIN
  UPDATE projects SET room_version=room_version+1 WHERE id=OLD.project;
END;

-- Authorship persists after removal from a project.
CREATE INDEX annotations_by_author ON annotations(author, project);
CREATE INDEX layers_by_author ON project_layers(author, project);
CREATE TRIGGER room_author_renamed AFTER UPDATE OF name ON profiles WHEN NEW.name<>OLD.name BEGIN
  UPDATE projects SET room_version=room_version+1 WHERE id IN (
    SELECT project FROM annotations WHERE author=NEW.id
    UNION SELECT project FROM project_layers WHERE author=NEW.id
  );
END;
