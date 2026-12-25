import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openKeeper, remy, type Evidence, type Span } from "../src/memory-keeper/index.ts"

const dir = mkdtempSync(join(tmpdir(), "squid-mind-demo-"))
const options = {
  file: join(dir, "memory.sqlite"),
  keeperId: remy.keeperId,
  ownerId: "inky",
  workspaceIds: ["clock"],
}
function message(messageId: string, span: Span, workspaceId: string | null = "clock"): Evidence {
  return {
    ownerId: options.ownerId,
    workspaceId,
    conversationId: "demo",
    messageId,
    origin: "user",
    text: span.quote,
    approved: [span],
  }
}
let keeper = openKeeper(options)
try {
  const clock = keeper.project("clock")
  await keeper.personal.write.record(
    message("m1", { type: "user", key: "style", quote: "请用具体例子说明。" }, null),
  )
  const decision = {
    type: "decision",
    key: "timer",
    stage: "confirmed",
    quote: "挂钟预览每秒更新一次。",
  } as const
  const old = (await clock.write.record(message("m2", decision))).items[0]!
  console.log("写入", old.content)
  console.log(
    "查询",
    clock.read.search({ keyword: "挂钟预览" }).map((m) => m.source),
  )
  clock.write.revise(old, message("m3", { ...decision, quote: "挂钟预览改为每分钟更新一次。" }))
  console.log(
    "更正",
    clock.read.history(old.memoryId).map((m) => [m.status, m.content]),
  )
  const temp = (
    await clock.write.record(
      message("m4", { type: "episodic", key: "sample", quote: "演示中讨论了蓝色表盘。" }),
    )
  ).items[0]!
  await clock.write.summarize([temp])
  clock.write.forget(temp.memoryId, "user_requested")
  await clock.write.record(
    message("m5", {
      type: "working",
      key: "receipt",
      quote: "未决问题：重开窗口后是否只有一个计时器？待查回执。",
      expiresAt: Date.now() + 3600000,
    }),
  )
  keeper.close()
  keeper = openKeeper(options)
  const { read } = keeper.project("clock")
  console.log("重启后，已遗忘的表盘及摘要命中数", read.search({ keyword: "蓝色表盘" }).length)
  const context = read.restore()
  console.log(
    "恢复",
    context.items.map((m) => [m.status, m.content]),
    "可执行",
    context.canExecute,
  )
} finally {
  keeper.close()
  rmSync(dir, { recursive: true, force: true })
}
