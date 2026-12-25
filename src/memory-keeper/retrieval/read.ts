import type { SQLInputValue } from "node:sqlite"
import type { Memory, Query, Recall, RecallQuery } from "../memory/model.ts"
import { ensure, integer, shape, validateQuery } from "../policy/validation.ts"
import { transaction } from "../storage/database.ts"
import { fields, Ledger } from "../storage/ledger.ts"

type Group = "preferences" | "decisions" | "events" | "work"
const groups: Record<Group, string> = {
  preferences: "kind='user' AND state='active'",
  decisions: "kind='decision' AND stage='confirmed' AND state='active'",
  events: "kind='episodic' AND importance>=3 AND state='active'",
  work: "kind='working'",
}

function find(book: Ledger, q: RecallQuery, now: number, group?: Group) {
  const where = ["scope=?", "current=1", "(expires IS NULL OR expires>?)"]
  const params: SQLInputValue[] = [book.scope, now]
  if (group) where.push(groups[group])
  if (q.type) {
    where.push("kind=?")
    params.push(q.type)
  }
  if (q.from !== undefined) {
    where.push("updated>=?")
    params.push(q.from)
  }
  if (q.to !== undefined) {
    where.push("updated<=?")
    params.push(q.to)
  }

  // Keep even rank and result counts independent of other employees' text.
  const match: string[] = []
  if (q.keyword) {
    if ([...q.keyword].length < 3) {
      match.push("instr(a.content,?)>0")
      params.push(q.keyword)
    } else {
      match.push("EXISTS(SELECT 1 FROM search WHERE rowid=a.rid AND search MATCH ?)")
      params.push('"' + q.keyword.replaceAll('"', '""') + '"')
    }
  }
  if (q.topic) params.push(q.topic)
  params.push(q.limit ?? 20)
  const order =
    group === "events" || group === "work"
      ? "a.updated DESC,a.importance DESC"
      : "a.importance DESC,a.updated DESC"
  const rows = book.db
    .prepare(
      `
    WITH allowed AS MATERIALIZED (
      SELECT rid,content,importance,updated FROM revisions WHERE ${where.join(" AND ")}
    )
    SELECT ${fields} FROM allowed a JOIN revisions r ON r.rid=a.rid LEFT JOIN sources s ON s.rid=r.rid
    ${match.length ? "WHERE " + match.join(" AND ") : ""}
    ORDER BY ${q.topic ? "(instr(a.content,?)>0) DESC," : ""}
      ${order},a.rid DESC LIMIT ?
  `,
    )
    .all(...params)
  return rows.map((row) => book.decode(row, now))
}

function pack(items: Memory[], q: RecallQuery): Recall {
  const result: Recall = { items: [], warnings: [], canExecute: false }
  const budget = q.budget ?? 6000
  for (const memory of items) {
    if (result.items.length === (q.limit ?? 10)) break
    const warnings: string[] = []
    if (memory.status === "conflict") warnings.push(memory.memoryId + " 存在冲突，需核实")
    if (memory.status === "pending" || memory.type === "working")
      warnings.push(memory.memoryId + " 待核实")
    result.items.push(memory)
    result.warnings.push(...warnings)
    if (JSON.stringify(result).length > budget) {
      result.items.pop()
      result.warnings.splice(result.warnings.length - warnings.length)
    }
  }
  return result
}

export interface Bounds {
  limit?: number
  budget?: number
}

export function reader(book: Ledger, personal: Ledger, clock: () => number) {
  function snapshot<T>(action: (now: number) => T) {
    return transaction(book.db, () => action(clock()), false)
  }
  return Object.freeze({
    get: (memoryId: string) => snapshot((now) => book.get(memoryId, now)),
    history: (memoryId: string) => snapshot((now) => book.history(memoryId, now)),
    source(memoryId: string, version?: number) {
      if (version !== undefined) integer(version, 1)
      return snapshot((now) =>
        version === undefined
          ? book.get(memoryId, now)?.source
          : book.history(memoryId, now).find((m) => m.version === version)?.source,
      )
    },
    search(query: Query = {}) {
      validateQuery(query)
      return snapshot((now) => find(book, query, now))
    },
    recall(query: RecallQuery = {}) {
      validateQuery(query, true)
      return snapshot((now) => pack(find(book, { ...query, limit: 100 }, now), query))
    },
    restore(bounds: Bounds = {}) {
      shape(bounds as unknown, ["limit", "budget"])
      validateQuery(bounds, true)
      ensure(book.workspaceId !== null, "PROJECT_REQUIRED")
      return snapshot((now) => {
        const queues = (Object.keys(groups) as Group[]).map((group) =>
          find(group === "preferences" ? personal : book, { limit: 100 }, now, group),
        )
        // Interleave categories so preferences alone cannot fill the context.
        const ordered: Memory[] = []
        for (let i = 0; i < 100; i++) {
          for (const queue of queues) if (queue[i]) ordered.push(queue[i]!)
        }
        return pack(ordered, bounds)
      })
    },
  })
}
