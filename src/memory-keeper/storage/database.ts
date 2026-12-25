import { DatabaseSync } from "node:sqlite"
import { createHash } from "node:crypto"
import { ensure } from "../policy/validation.ts"

export function hash(...parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex")
}

export function transaction<T>(db: DatabaseSync, work: () => T, write = true): T {
  db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN")
  try {
    const result = work()
    db.exec("COMMIT")
    return result
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK")
    throw error
  }
}

export function connect(file: string) {
  const db = new DatabaseSync(file, { timeout: 3000 })
  try {
    ensure(
      db.prepare("SELECT 1 FROM pragma_module_list WHERE name='fts5'").get(),
      "SQLite FTS5 is required. Use Node.js 24.9.0 with FTS5 enabled.",
    )
    db.exec("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON")
    transaction(db, () => {
      const version = db.prepare("PRAGMA user_version").get()?.user_version
      if (version === 0) db.exec(schema)
      else ensure(version === 1, "UNKNOWN_SCHEMA")
    })
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

const schema = `
CREATE TABLE keepers(
  keeper TEXT PRIMARY KEY, owner TEXT NOT NULL, definition TEXT NOT NULL
) STRICT;
CREATE TABLE sessions(
  session TEXT PRIMARY KEY, keeper TEXT NOT NULL REFERENCES keepers,
  opened INTEGER NOT NULL, closed INTEGER
) STRICT;
-- Receipts also block replay after erasure. No message text or memory IDs.
CREATE TABLE receipts(
  event TEXT PRIMARY KEY, digest TEXT
) STRICT;
CREATE TABLE revisions(
  rid INTEGER PRIMARY KEY, event TEXT REFERENCES receipts,
  scope TEXT NOT NULL, mid TEXT NOT NULL, version INTEGER NOT NULL,
  current INTEGER NOT NULL CHECK(current IN (0,1)),
  body TEXT NOT NULL CHECK(json_valid(body)),
  kind TEXT AS (json_extract(body,'$.type')),
  subject TEXT AS (json_extract(body,'$.key')),
  content TEXT AS (json_extract(body,'$.content')),
  state TEXT AS (json_extract(body,'$.status')),
  stage TEXT AS (json_extract(body,'$.stage')),
  importance INTEGER AS (json_extract(body,'$.importance')),
  updated INTEGER AS (json_extract(body,'$.updatedAt')),
  expires INTEGER AS (json_extract(body,'$.expiresAt')),
  UNIQUE(scope,mid,version)
) STRICT;
CREATE UNIQUE INDEX head ON revisions(scope,mid) WHERE current=1;
CREATE INDEX subjects ON revisions(scope,kind,subject) WHERE current=1;
CREATE INDEX recent ON revisions(scope,updated DESC) WHERE current=1;
CREATE TABLE sources(
  rid INTEGER PRIMARY KEY REFERENCES revisions ON DELETE CASCADE,
  evidence TEXT NOT NULL, checksum TEXT NOT NULL
) STRICT;
CREATE TABLE dependencies(
  scope TEXT NOT NULL, parent TEXT NOT NULL, child TEXT NOT NULL,
  PRIMARY KEY(scope,parent,child)
) STRICT;
CREATE VIRTUAL TABLE search USING fts5(content, tokenize='trigram case_sensitive 1');
INSERT INTO search(search,rank) VALUES ('secure-delete',1);
CREATE TRIGGER index_head AFTER INSERT ON revisions WHEN new.current=1 BEGIN
  INSERT INTO search(rowid,content) VALUES(new.rid,new.content);
END;
CREATE TRIGGER drop_old AFTER UPDATE OF current ON revisions WHEN old.current=1 AND new.current=0 BEGIN
  DELETE FROM search WHERE rowid=old.rid;
END;
CREATE TRIGGER forget_head AFTER DELETE ON revisions WHEN old.current=1 BEGIN
  DELETE FROM search WHERE rowid=old.rid;
END;
PRAGMA user_version=1;
`
