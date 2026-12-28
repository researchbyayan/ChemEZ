-- ChemEZ's backup area. Safe to run more than once.
-- The function also creates key_backup itself on first use, with the same statement.
CREATE SCHEMA IF NOT EXISTS chemez_backup;

-- Each person's own AI service keys, encrypted by the function before they are stored
-- (AES-256-GCM with KEY_ENCRYPTION_SECRET, a fresh 12-byte IV, bound to "namespace|name").
-- namespace is 'user:<sub>' or 'publik:<id>'. Only the IV and ciphertext (with its tag) are kept.
CREATE TABLE IF NOT EXISTS chemez_backup.key_backup (
  namespace TEXT NOT NULL,
  name TEXT NOT NULL,
  iv BYTEA NOT NULL,
  ciphertext BYTEA NOT NULL,
  updated TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (namespace, name)
);
