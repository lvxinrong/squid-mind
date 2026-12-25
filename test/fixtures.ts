import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import type { TestContext } from "node:test"
import {
  openKeeper,
  type Evidence,
  type KeeperOptions,
  type Span,
} from "../src/memory-keeper/index.ts"

export function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "remy-test-"))
  const file = join(dir, "test.sqlite")
  const handles: ReturnType<typeof openKeeper>[] = []
  t.after(() => {
    for (const keeper of handles) keeper.close()
    rmSync(dir, { recursive: true, force: true })
  })
  function start(options: Partial<KeeperOptions> = {}) {
    const keeper = openKeeper({
      file,
      keeperId: "0002",
      ownerId: "inky",
      workspaceIds: ["clock", "B"],
      ...options,
    })
    handles.push(keeper)
    return keeper
  }
  return { file, start }
}

export function event(messageId: string, ...approved: Span[]): Evidence {
  return {
    messageId,
    conversationId: "c1",
    origin: "user",
    workspaceId: "clock",
    ownerId: "inky",
    text: approved.map((s) => s.quote).join("\n"),
    approved,
  }
}

export function decision(quote: string): Span {
  return { quote, type: "decision", key: "strategy", stage: "confirmed" }
}

export function episode(quote: string, key = "meeting"): Span {
  return { quote, key, type: "episodic" }
}

export function preference(quote: string): Evidence {
  return { ...event("pref", { type: "user", quote, key: "style" }), workspaceId: null }
}
