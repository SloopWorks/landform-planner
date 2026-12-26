-- Only keyed digests and an opaque request ID are persisted. Keep spent
-- reservations for one rolling day so parallel requests share a hard cap.
CREATE TABLE email_challenges (
  challenge TEXT PRIMARY KEY,
  mailbox TEXT NOT NULL,
  proof TEXT,
  created INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5)
) STRICT, WITHOUT ROWID;
CREATE INDEX email_challenges_created ON email_challenges(created);
CREATE INDEX email_challenges_mailbox ON email_challenges(mailbox, created);
