export const kinds = ["identity", "user", "episodic", "project", "working", "decision"] as const
export type Kind = (typeof kinds)[number]
export const stages = ["idea", "discussing", "confirmed", "deferred", "rejected"] as const
export type Stage = (typeof stages)[number]
export type State = "active" | "pending" | "conflict" | "expired" | "superseded"
export type Origin = "user" | "runtime" | "employee"
export type SourceType =
  | "user_explicit"
  | "user_confirmed"
  | "runtime"
  | "employee"
  | "model_summary"
  | "model_inference"

// The host attests each retainable span. The provider cannot create these attestations.
export interface Span {
  quote: string
  type: Kind
  key: string
  stage?: Stage
  reason?: string
  alternatives?: string
  reviewWhen?: string
  expiresAt?: number
}
export interface Evidence {
  ownerId: string
  workspaceId: string | null
  conversationId: string
  messageId: string
  origin: Origin
  text: string
  approved: Span[]
}
export interface Proposal {
  index: number
  type: Kind
  importance?: number
  conflict?: boolean
}
export interface Reference {
  memoryId: string
  version: number
}
export interface Source {
  sourceType: SourceType
  conversationId: string | null
  sourceMessageId: string | null
  parents: Reference[]
}
export interface Memory extends Reference {
  keeperId: string
  ownerId: string
  workspaceId: string | null
  type: Kind
  key: string
  content: string
  stage: Stage | null
  reason: string | null
  alternatives: string | null
  reviewWhen: string | null
  status: State
  importance: number
  createdAt: number
  updatedAt: number
  expiresAt: number | null
  supersedesVersion: number | null
  source: Source
}
export interface Query {
  keyword?: string
  type?: Kind
  from?: number
  to?: number
  limit?: number
}
export interface RecallQuery extends Query {
  topic?: string
  budget?: number
}
export interface Recall {
  items: Memory[]
  warnings: string[]
  canExecute: false
}
export interface Provider {
  extract(spans: readonly Readonly<Span>[]): unknown | Promise<unknown>
  summarize?(contents: readonly string[]): unknown | Promise<unknown>
}

export class FakeProvider implements Provider {
  extract(spans: readonly Readonly<Span>[]): Proposal[] {
    return spans.map(({ type }, index) => ({ index, type, importance: 3 }))
  }
  summarize(contents: readonly string[]) {
    return { content: contents.join(" / "), inference: false }
  }
}
