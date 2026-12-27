-- Provider identifiers are digested and scoped to an invitation revision.
-- Each Landform profile may explicitly connect one identity per issuer.
CREATE TABLE provider_links (
  provider TEXT NOT NULL CHECK(provider IN ('google','apple')),
  identity TEXT NOT NULL,
  revision TEXT NOT NULL,
  person TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  PRIMARY KEY (provider, identity),
  UNIQUE (person, provider, revision)
) STRICT, WITHOUT ROWID;

-- Only the browser holds the verifier. Deleting its web session also cancels
-- any incomplete link. An Apple form POST can stage a verified subject digest
-- briefly while the browser returns with its SameSite=Lax session.
CREATE TABLE provider_flows (
  digest TEXT PRIMARY KEY,
  expires INTEGER NOT NULL,
  target TEXT NOT NULL,
  session TEXT REFERENCES sessions(digest) ON DELETE CASCADE,
  pending TEXT CHECK(pending IS NULL OR session IS NOT NULL)
) STRICT, WITHOUT ROWID;
CREATE INDEX provider_flows_expiry ON provider_flows(expires);
CREATE INDEX provider_flows_session ON provider_flows(session);
