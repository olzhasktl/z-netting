import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rounds (
  id TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  mode TEXT NOT NULL,
  b_address TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  plan_json TEXT,
  plan_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  round_id TEXT NOT NULL REFERENCES rounds(id),
  role TEXT NOT NULL,
  invite_hash TEXT NOT NULL UNIQUE,
  public_key TEXT,
  fingerprint TEXT,
  joined_at TEXT,
  PRIMARY KEY (round_id, role)
);
CREATE TABLE IF NOT EXISTS positions (
  round_id TEXT NOT NULL REFERENCES rounds(id),
  role TEXT NOT NULL,
  position TEXT NOT NULL,
  address TEXT NOT NULL,
  signature TEXT NOT NULL,
  PRIMARY KEY (round_id, role)
);
CREATE TABLE IF NOT EXISTS approvals (
  round_id TEXT NOT NULL REFERENCES rounds(id),
  role TEXT NOT NULL,
  decision TEXT NOT NULL,
  plan_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  PRIMARY KEY (round_id, role)
);
CREATE TABLE IF NOT EXISTS payments (
  round_id TEXT PRIMARY KEY REFERENCES rounds(id),
  network TEXT NOT NULL,
  txid TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  UNIQUE (network, txid)
);
CREATE TABLE IF NOT EXISTS receipts (
  round_id TEXT PRIMARY KEY REFERENCES rounds(id),
  fields_json TEXT NOT NULL,
  method TEXT NOT NULL,
  signature TEXT NOT NULL,
  mismatches TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
`;

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

// Validation of state and the write happen inside one synchronous block, so no other
// request can interleave between the check and the insert.
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
