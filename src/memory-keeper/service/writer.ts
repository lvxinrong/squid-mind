import { randomUUID } from "node:crypto"
import type {
  Evidence,
  Memory,
  Proposal,
  Provider,
  Reference,
  SourceType,
} from "../memory/model.ts"
import { ensure, id, proposals, shape, string, validateEvidence } from "../policy/validation.ts"
import { transaction } from "../storage/database.ts"
import type { Ledger } from "../storage/ledger.ts"

function materialize(book: Ledger, event: Evidence, p: Proposal, now: number): Memory {
  const span = event.approved[p.index]!
  const sourceType: SourceType =
    event.origin !== "user"
      ? event.origin
      : span.stage === "confirmed"
        ? "user_confirmed"
        : "user_explicit"
  return {
    keeperId: book.keeperId,
    ownerId: book.ownerId,
    workspaceId: book.workspaceId,
    memoryId: randomUUID(),
    version: 1,
    supersedesVersion: null,
    content: span.quote,
    type: span.type,
    key: span.key,
    importance: p.importance ?? 3,
    stage: span.stage ?? null,
    reason: span.reason ?? null,
    alternatives: span.alternatives ?? null,
    reviewWhen: span.reviewWhen ?? null,
    status:
      p.conflict || span.type === "working" || span.type === "identity" ? "pending" : "active",
    createdAt: now,
    updatedAt: now,
    expiresAt: span.expiresAt ?? null,
    source: {
      sourceType,
      conversationId: event.conversationId,
      sourceMessageId: event.messageId,
      parents: [],
    },
  }
}

function persist(book: Ledger, next: Memory, now: number) {
  const peers = book.peers(next.type, next.key, now).filter((m) => m.memoryId !== next.memoryId)
  const hasActive = peers.some((old) => old.status === "active")
  const conflict = peers.some((old) => {
    // A correction leaves dissent visible. Without an active value, repetition cannot settle it.
    if (old.status === "conflict") return !hasActive
    return (
      old.content !== next.content ||
      old.stage !== next.stage ||
      old.reviewWhen !== next.reviewWhen
    )
  })
  if (conflict) {
    // An explicit versioned correction can settle the value, but never deletes other evidence.
    if (next.version === 1) next.status = "conflict"
    for (const old of peers) {
      if (old.status === "conflict") continue
      book.append({
        ...old,
        status: "conflict",
        updatedAt: now,
        version: old.version + 1,
        supersedesVersion: old.version,
      })
    }
  }
  book.append(next)
  return next
}

export function writer(book: Ledger, provider: Provider, clock: () => number) {
  function validate(event: Evidence) {
    validateEvidence(event, book.ownerId, book.workspaceId, clock())
  }
  return Object.freeze({
    async record(input: Evidence) {
      const event = structuredClone(input)
      validate(event)
      if (!book.claim(event, "record", true)) return { duplicate: true, items: [] }
      const raw = await provider.extract(structuredClone(event.approved))
      const candidates = proposals(raw, event.approved)
      if (!candidates.length) return { duplicate: false, items: [] }
      return transaction(book.db, () => {
        validate(event)
        if (!book.claim(event, "record")) return { duplicate: true, items: [] }
        const now = clock()
        const items = candidates.map((p) => persist(book, materialize(book, event, p, now), now))
        return { duplicate: false, items }
      })
    },

    // Explicit corrections are a trusted host action. No provider participates.
    revise(ref: Reference, input: Evidence) {
      const event = structuredClone(input)
      validate(event)
      ensure(event.approved.length === 1)
      const span = event.approved[0]!
      ensure(
        event.origin === "user" || (span.type === "working" && event.origin === "runtime"),
        "CORRECTION_DENIED",
      )
      return transaction(book.db, () => {
        const now = clock()
        const old = book.require(ref, now)
        ensure(
          old.type === span.type && old.key === span.key && !old.source.parents.length,
          "CORRECTION_DENIED",
        )
        if (old.type === "decision" && old.stage === "confirmed") {
          ensure(span.stage === "confirmed", "CONFIRMATION_REQUIRED")
        }
        ensure(book.claim(event, "revise:" + old.memoryId), "SOURCE_REUSED")
        const next = materialize(
          book,
          event,
          { index: 0, type: span.type, importance: old.importance },
          now,
        )
        next.memoryId = old.memoryId
        next.createdAt = old.createdAt
        next.version = old.version + 1
        next.supersedesVersion = old.version
        return persist(book, next, now)
      })
    },

    async summarize(input: Reference[]) {
      const refs = structuredClone(input)
      ensure(Array.isArray(refs) && refs.length && refs.length <= 16 && provider.summarize)
      ensure(new Set(refs.map((r) => r.memoryId)).size === refs.length)
      function parents() {
        const now = clock()
        return refs.map((ref) => {
          const m = book.require(ref, now)
          ensure(m.status === "active", "INACTIVE_PARENT")
          return m
        })
      }
      const contents = transaction(book.db, () => parents().map((m) => m.content), false)
      const proposal = structuredClone(await provider.summarize(contents))
      shape(proposal, ["content", "inference"])
      const { content, inference } = proposal
      string(content)
      ensure(typeof inference === "boolean")
      return transaction(book.db, () => {
        const inputs = parents()
        const now = clock()
        const ttl = inputs.flatMap((m) => (m.expiresAt === null ? [] : [m.expiresAt]))
        const item: Memory = {
          keeperId: book.keeperId,
          ownerId: book.ownerId,
          workspaceId: book.workspaceId,
          memoryId: randomUUID(),
          version: 1,
          supersedesVersion: null,
          key: randomUUID(),
          type: "episodic",
          stage: null,
          reason: null,
          alternatives: null,
          reviewWhen: null,
          importance: 1,
          content,
          status: inference ? "pending" : "active",
          createdAt: now,
          updatedAt: now,
          expiresAt: ttl.length ? Math.min(...ttl) : null,
          source: {
            sourceType: inference ? "model_inference" : "model_summary",
            conversationId: null,
            sourceMessageId: null,
            parents: refs.map(({ memoryId, version }) => ({ memoryId, version })),
          },
        }
        book.append(item)
        return item
      })
    },

    forget(memoryId: string, reason: "user_requested") {
      id(memoryId)
      ensure(reason === "user_requested", "USER_REQUEST_REQUIRED")
      return transaction(book.db, () => {
        // Erasure must remain possible even if the source itself is damaged.
        const found = book.db
          .prepare("SELECT 1 FROM revisions WHERE scope=? AND mid=?")
          .get(book.scope, memoryId)
        if (found) book.erase(memoryId, true)
        return Boolean(found)
      })
    },
  })
}
