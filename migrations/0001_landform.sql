CREATE TABLE profiles (
  id TEXT PRIMARY KEY, github_id TEXT UNIQUE NOT NULL,
  handle TEXT COLLATE NOCASE UNIQUE NOT NULL, name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#147563',
  units TEXT NOT NULL DEFAULT 'imperial' CHECK(units IN ('imperial','metric'))
);
CREATE TABLE sessions (
  digest TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('web','quest')), expires INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires);
CREATE INDEX sessions_person ON sessions(person);
CREATE TABLE pairing (
  digest TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL,
  person TEXT REFERENCES profiles(id) ON DELETE CASCADE, expires INTEGER NOT NULL
);
CREATE INDEX pairing_expiry ON pairing(expires);

CREATE TABLE projects (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES profiles(id),
  name TEXT NOT NULL, notes TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  updated INTEGER NOT NULL, nonce TEXT NOT NULL,
  width REAL NOT NULL, height REAL NOT NULL, frame TEXT NOT NULL
);
CREATE INDEX projects_owner ON projects(owner);
CREATE TABLE payloads (
  project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('scene','snapshot')),
  part INTEGER NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY (project,kind,part)
);
CREATE TABLE members (
  project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  person TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('editor','viewer')),
  PRIMARY KEY (project,person)
);
CREATE INDEX memberships ON members(person);
CREATE VIEW access AS
  SELECT id AS project,owner AS person,'owner' AS role FROM projects
  UNION ALL SELECT project,person,role FROM members;
CREATE TABLE annotations (
  project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id TEXT NOT NULL, author TEXT NOT NULL REFERENCES profiles(id),
  label TEXT NOT NULL, color TEXT NOT NULL, points TEXT NOT NULL, created INTEGER NOT NULL,
  PRIMARY KEY(project,id)
);
CREATE TABLE presence (
  project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  person TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  session TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
  point TEXT, expires INTEGER NOT NULL, PRIMARY KEY(project,session)
);
CREATE INDEX presence_expiry ON presence(expires);
CREATE TRIGGER leave_on_removal AFTER DELETE ON members BEGIN
  DELETE FROM presence WHERE project=OLD.project AND person=OLD.person;
END;
