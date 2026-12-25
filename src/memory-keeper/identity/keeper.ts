import { randomUUID } from "node:crypto"
import { FakeProvider, type Provider } from "../memory/model.ts"
import { ensure, id, integer, string } from "../policy/validation.ts"
import { reader } from "../retrieval/read.ts"
import { writer } from "../service/writer.ts"
import { connect, transaction } from "../storage/database.ts"
import { Ledger } from "../storage/ledger.ts"

export const remy = Object.freeze({
  definition: "memory-keeper/v1",
  keeperId: "0002",
  name: "拾遗",
  englishName: "Remy",
  role: "记忆官",
  partner: "知墨",
})

export interface KeeperOptions {
  file: string
  keeperId: string
  ownerId: string
  workspaceIds: readonly string[]
  provider?: Provider
  clock?: () => number
}

// Only the trusted host constructs a keeper. Hand out a scoped reader to callers.
export function openKeeper(options: KeeperOptions) {
  const {
    file,
    keeperId,
    ownerId,
    workspaceIds,
    provider = new FakeProvider(),
    clock = Date.now,
  } = options
  string(file, 4096)
  id(keeperId)
  id(ownerId)
  ensure(keeperId !== ownerId && Array.isArray(workspaceIds))
  for (const workspace of workspaceIds) id(workspace)
  const grants = new Set(workspaceIds)
  const now = () => {
    const time = clock()
    integer(time)
    return time
  }
  const sessionId = randomUUID()
  const db = connect(file)
  try {
    transaction(db, () => {
      db.prepare("INSERT OR IGNORE INTO keepers VALUES(?,?,?)").run(
        keeperId,
        ownerId,
        remy.definition,
      )
      const row = db.prepare("SELECT owner,definition FROM keepers WHERE keeper=?").get(keeperId)
      ensure(row?.owner === ownerId && row.definition === remy.definition, "BINDING_DENIED")
      db.prepare("INSERT INTO sessions VALUES(?,?,?,NULL)").run(sessionId, keeperId, now())
    })
  } catch (error) {
    db.close()
    throw error
  }

  const personal = new Ledger(db, keeperId, ownerId, null)
  function scoped(book: Ledger) {
    return Object.freeze({ read: reader(book, personal, now), write: writer(book, provider, now) })
  }
  return Object.freeze({
    keeperId,
    ownerId,
    sessionId,
    personal: scoped(personal),
    project(workspaceId: string) {
      ensure(grants.has(workspaceId), "SCOPE_DENIED")
      return scoped(new Ledger(db, keeperId, ownerId, workspaceId))
    },
    close() {
      if (!db.isOpen) return
      try {
        db.prepare("UPDATE sessions SET closed=? WHERE session=?").run(now(), sessionId)
      } finally {
        db.close()
      }
    },
  })
}
