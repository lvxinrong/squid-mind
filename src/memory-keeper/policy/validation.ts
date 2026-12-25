import { kinds, stages } from "../memory/model.ts"
import type { Evidence, Proposal, RecallQuery, Span } from "../memory/model.ts"

export function ensure(value: unknown, code = "INVALID_INPUT"): asserts value {
  if (!value) throw new Error(code)
}

export function shape(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  ensure(value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)
  ensure(Object.keys(value).every((k) => keys.includes(k)))
}
export function integer(
  value: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): asserts value is number {
  ensure(typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max)
}
export function string(value: unknown, max = 8192): asserts value is string {
  ensure(
    typeof value === "string" &&
      value.trim() &&
      value.length <= max &&
      !value.includes("\0") &&
      value.isWellFormed(),
  )
}
export function id(value: unknown): asserts value is string {
  string(value, 128)
  ensure(value.trim() === value)
}

export function validateEvidence(
  event: Evidence,
  owner: string,
  workspace: string | null,
  now: number,
) {
  shape(event, [
    "ownerId",
    "workspaceId",
    "conversationId",
    "messageId",
    "origin",
    "text",
    "approved",
  ])
  ensure(event.ownerId === owner && event.workspaceId === workspace, "SCOPE_DENIED")
  id(event.messageId)
  id(event.conversationId)
  ensure(["user", "runtime", "employee"].includes(event.origin))
  string(event.text, 65536)
  ensure(Array.isArray(event.approved))
  integer(event.approved.length, 1, 32)
  const keys = new Set<string>()
  for (const span of event.approved) {
    shape(span, [
      "type",
      "key",
      "quote",
      "stage",
      "reviewWhen",
      "reason",
      "alternatives",
      "expiresAt",
    ])
    ensure(kinds.includes(span.type))
    id(span.key)
    ensure(!keys.has(span.key), "DUPLICATE_KEY")
    keys.add(span.key)
    string(span.quote)
    ensure(event.text.includes(span.quote), "UNSUPPORTED_QUOTE")
    if (span.type === "identity" || span.type === "user") {
      ensure(event.origin === "user" && workspace === null, "USER_ONLY")
    }
    if (span.type === "project" || span.type === "working" || span.type === "decision") {
      ensure(workspace !== null, "PROJECT_REQUIRED")
    }
    if (span.type === "decision") {
      ensure(span.stage && stages.includes(span.stage))
      if (event.origin !== "user") ensure(span.stage === "idea" || span.stage === "discussing")
      if (span.stage === "deferred") ensure(span.reviewWhen)
      for (const detail of [span.reason, span.alternatives, span.reviewWhen]) {
        if (detail !== undefined) {
          string(detail, 1024)
          ensure(span.quote.includes(detail), "UNSUPPORTED_QUOTE")
        }
      }
    } else {
      ensure(
        [span.stage, span.reason, span.alternatives, span.reviewWhen].every((v) => v === undefined),
      )
    }
    if (span.type === "working" || span.expiresAt !== undefined) integer(span.expiresAt, now + 1)
  }
}

// Copy once before checking so provider-owned objects cannot mutate after validation.
export function proposals(raw: unknown, approved: Span[]): Proposal[] {
  const values: unknown = structuredClone(raw)
  ensure(Array.isArray(values) && values.length <= approved.length, "INVALID_PROPOSALS")
  const seen = new Set<number>()
  const result: Proposal[] = []
  for (const value of values) {
    shape(value, ["index", "type", "importance", "conflict"])
    integer(value.index, 0, approved.length - 1)
    const span = approved[value.index]!
    ensure(!seen.has(value.index) && value.type === span.type, "UNSUPPORTED_PROPOSAL")
    seen.add(value.index)
    if (value.importance !== undefined) integer(value.importance, 1, 5)
    if (value.conflict !== undefined) ensure(typeof value.conflict === "boolean")
    result.push({
      index: value.index,
      type: span.type,
      importance: value.importance ?? 3,
      conflict: value.conflict ?? false,
    })
  }
  return result
}

export function validateQuery(q: RecallQuery, recall = false) {
  shape(q as unknown, [
    "keyword",
    "type",
    "from",
    "to",
    "limit",
    ...(recall ? ["topic", "budget"] : []),
  ])
  if ("type" in q) ensure(kinds.includes(q.type))
  if ("keyword" in q) string(q.keyword, 256)
  if ("topic" in q) string(q.topic, 256)
  if ("from" in q) integer(q.from)
  if ("to" in q) integer(q.to, q.from ?? 0)
  if ("limit" in q) integer(q.limit, 1, 100)
  if ("budget" in q) integer(q.budget, 0, 100000)
}
