import type { DatabaseSync, SQLOutputValue } from "node:sqlite"
import type { Evidence, Memory, Reference } from "../memory/model.ts"
import { ensure, id, integer } from "../policy/validation.ts"
import { hash } from "./database.ts"

type Row = Record<string, SQLOutputValue>

export const fields = "r.rid,r.mid,r.version,r.current,r.body,s.evidence,s.checksum"
export const joined = "revisions r LEFT JOIN sources s ON s.rid=r.rid"

export class Ledger {
  readonly db: DatabaseSync
  readonly scope: string
  readonly keeperId: string
  readonly ownerId: string
  readonly workspaceId: string | null

  constructor(db: DatabaseSync, keeperId: string, ownerId: string, workspaceId: string | null) {
    this.db = db
    this.keeperId = keeperId
    this.ownerId = ownerId
    this.workspaceId = workspaceId
    this.scope = JSON.stringify([keeperId, ownerId, workspaceId])
  }

  claim(event: Evidence, action: string, checkOnly = false) {
    const token = hash(this.scope, event.conversationId, event.messageId)
    const digest = hash(
      this.scope,
      action,
      event.origin,
      event.text,
      event.approved.map((span) => Object.entries(span).sort(([a], [b]) => a.localeCompare(b))),
    )
    const receipt = this.db.prepare("SELECT digest FROM receipts WHERE event=?").get(token)
    if (receipt) {
      ensure(receipt.digest === null || receipt.digest === digest, "SOURCE_REUSED")
      return false
    }
    if (!checkOnly) this.db.prepare("INSERT INTO receipts VALUES(?,?)").run(token, digest)
    return true
  }

  private unpack(row: Row, now: number): Memory {
    ensure(
      typeof row.body === "string" &&
        typeof row.evidence === "string" &&
        hash(this.scope, row.mid, row.version, row.body, row.evidence) === row.checksum,
      "SOURCE_DAMAGED",
    )
    const memory: Memory = { ...JSON.parse(row.body), source: JSON.parse(row.evidence) }
    if (!row.current) memory.status = "superseded"
    else if (memory.expiresAt !== null && memory.expiresAt <= now) memory.status = "expired"
    return memory
  }

  decode(row: Row, now: number): Memory {
    const memory = this.unpack(row, now)
    const queue = [...memory.source.parents]
    const seen = new Set<string>()
    while (queue.length) {
      const ref = queue.pop()!
      const key = JSON.stringify(ref)
      if (seen.has(key)) continue
      seen.add(key)
      const parent = this.db
        .prepare(
          `SELECT ${fields} FROM ${joined}
        WHERE r.scope=? AND r.mid=? AND r.version=? AND r.current=1`,
        )
        .get(this.scope, ref.memoryId, ref.version)
      ensure(parent, "SOURCE_DAMAGED")
      queue.push(...this.unpack(parent, now).source.parents)
    }
    return memory
  }

  get(memoryId: string, now: number): Memory | undefined {
    id(memoryId)
    const row = this.db
      .prepare(
        `SELECT ${fields} FROM ${joined}
      WHERE r.scope=? AND r.mid=? AND r.current=1`,
      )
      .get(this.scope, memoryId)
    return row && this.decode(row, now)
  }

  history(memoryId: string, now: number) {
    id(memoryId)
    return this.db
      .prepare(
        `SELECT ${fields} FROM ${joined}
      WHERE r.scope=? AND r.mid=? ORDER BY r.version`,
      )
      .all(this.scope, memoryId)
      .map((row) => this.decode(row, now))
  }

  require(ref: Reference, now: number) {
    integer(ref.version, 1)
    const memory = this.get(ref.memoryId, now)
    ensure(memory, "NOT_FOUND")
    ensure(memory.version === ref.version, "VERSION_CONFLICT")
    return memory
  }

  peers(type: string, key: string, now: number) {
    return this.db
      .prepare(
        `SELECT ${fields} FROM ${joined}
      WHERE r.scope=? AND r.current=1 AND r.event IS NOT NULL AND r.kind=? AND r.subject=?
      AND (r.expires IS NULL OR r.expires>?)`,
      )
      .all(this.scope, type, key, now)
      .map((row) => this.decode(row, now))
  }

  append(memory: Memory) {
    const { source, ...payload } = memory
    const { memoryId, version } = payload
    if (version > 1) {
      const changed = this.db
        .prepare(
          `UPDATE revisions SET current=0
        WHERE scope=? AND mid=? AND current=1 AND version=?`,
        )
        .run(this.scope, memoryId, version - 1)
      ensure(changed.changes === 1, "VERSION_CONFLICT")
      this.erase(memoryId, false)
    }
    const body = JSON.stringify(payload)
    const evidence = JSON.stringify(source)
    const token = source.sourceMessageId === null
      ? null
      : hash(this.scope, source.conversationId, source.sourceMessageId)
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO revisions(scope,mid,version,current,body,event)
      VALUES(?,?,?,1,?,?)`,
      )
      .run(this.scope, memoryId, version, body, token)
    this.db
      .prepare("INSERT INTO sources VALUES(?,?,?)")
      .run(lastInsertRowid, evidence, hash(this.scope, memoryId, version, body, evidence))
    for (const parent of source.parents) {
      this.db
        .prepare("INSERT INTO dependencies VALUES(?,?,?)")
        .run(this.scope, parent.memoryId, memoryId)
    }
  }

  // Collect the full closure before deleting any edges, including shared summaries.
  erase(memoryId: string, includeSelf: boolean) {
    const targets = this.db
      .prepare(
        `WITH RECURSIVE affected(mid) AS (
      SELECT ? UNION SELECT child FROM dependencies JOIN affected ON parent=mid WHERE scope=?
    ) SELECT mid FROM affected`,
      )
      .all(memoryId, this.scope)
    for (const { mid } of targets) {
      if (typeof mid !== "string" || (!includeSelf && mid === memoryId)) continue
      // Keep only a replay barrier. Do not retain a content digest as a guessing oracle.
      this.db
        .prepare(
          `UPDATE receipts SET digest=NULL WHERE event IN
            (SELECT event FROM revisions WHERE scope=? AND mid=?)`,
        )
        .run(this.scope, mid)
      this.db.prepare("DELETE FROM revisions WHERE scope=? AND mid=?").run(this.scope, mid)
      this.db
        .prepare("DELETE FROM dependencies WHERE scope=? AND (parent=? OR child=?)")
        .run(this.scope, mid, mid)
    }
  }
}
