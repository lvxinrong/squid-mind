import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { FakeProvider } from "../src/memory-keeper/index.ts"
import { decision, episode, event, fixture, preference } from "./fixtures.ts"

test("重启后新会话恢复四类上下文，保留未决问题和运行时来源", async (t) => {
  const { start, file } = fixture(t)
  const k = start()
  await k.personal.write.record(preference("希望举例说明"))
  const { write } = k.project("clock")
  await write.record(event("m", episode("第一次预览"), decision("采用圆形表盘")))
  await write.record({
    ...event("w", {
      type: "working",
      key: "receipt",
      quote: "未决：回执是否到达？",
      expiresAt: Date.now() + 100000,
    }),
    origin: "runtime",
  })
  k.close()
  k.close()
  await assert.rejects(write.record(event("other", episode("关闭后不可用"))))
  const fresh = start()
  assert.notEqual(fresh.sessionId, k.sessionId)
  const result = fresh.project("clock").read.restore()
  assert.deepEqual(
    result.items.map((m) => m.type),
    ["user", "decision", "episodic", "working"],
  )
  assert.equal(result.items[3]?.source.sourceType, "runtime")
  assert.equal(result.items[3]?.status, "pending")
  assert.equal(result.warnings.length, 1)
  assert.equal(result.canExecute, false)
  fresh.close()
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(db.prepare("SELECT count(*) n FROM sessions WHERE closed IS NOT NULL").get()?.n, 2)
    assert.equal(JSON.stringify(db.prepare("SELECT * FROM sessions").all()).includes("表盘"), false)
  } finally {
    db.close()
  }
})

test("两连接同时递交相同事件只有一次写入，重用 ID 篡改正文被拒", async (t) => {
  const { start } = fixture(t)
  const a = start().project("clock")
  const b = start().project("clock")
  const input = event("e", episode("首次出现"))
  const results = await Promise.all([a.write.record(input), b.write.record(input)])
  assert.equal(results.filter((r) => r.duplicate).length, 1)
  assert.equal(a.read.search().length, 1)
  await assert.rejects(b.write.record(event("e", episode("篡改"))), /SOURCE_REUSED/)
})

test("在第二条来源落库时注入失败，正文、索引、来源、幂等凭据整体回滚", async (t) => {
  const { start, file } = fixture(t)
  const { read, write } = start().project("clock")
  const db = new DatabaseSync(file)
  try {
    db.exec(`CREATE TRIGGER fail BEFORE INSERT ON sources WHEN (SELECT count(*) FROM sources)=1
      BEGIN SELECT raise(ABORT,'injected'); END`)
    const input = event("e", episode("故障注入"), decision("尚未完成"))
    await assert.rejects(write.record(input), /injected/)
    for (const table of ["sources", "revisions", "receipts", "search"]) {
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get()?.n, 0)
    }
    db.exec("DROP TRIGGER fail")
    await write.record(input)
    assert.equal(read.search().length, 2)
  } finally {
    db.close()
  }
})

test("两个连接读同一版后交错更正，拒绝过时版本", async (t) => {
  const { start } = fixture(t)
  const a = start().project("clock")
  const b = start().project("clock")
  const first = (await a.write.record(event("m", episode("原文")))).items[0]!
  const stale = b.read.get(first.memoryId)!
  const latest = a.write.revise(first, event("n", episode("正确版本")))
  assert.throws(() => b.write.revise(stale, event("o", episode("覆盖版本"))), /VERSION_CONFLICT/)
  assert.deepEqual(b.read.get(first.memoryId), latest)
  assert.equal(a.read.history(first.memoryId).length, 2)
})

test("模型等待期间另一连接执行遗忘，迟到的摘要不能复活原文", async (t) => {
  const { start } = fixture(t)
  const a = start().project("clock")
  const b = start().project("clock")
  const original = (await a.write.record(event("m", episode("不能复活")))).items[0]!
  const pending = a.write.summarize([original])
  b.write.forget(original.memoryId, "user_requested")
  await assert.rejects(pending, /NOT_FOUND/)
  assert.deepEqual(b.read.search(), [])
})

test("损坏或缺失的来源使正文和衍生查询失败，仍可遗忘", async (t) => {
  const { start, file } = fixture(t)
  const { write, read } = start().project("clock")
  const original = (await write.record(event("m", episode("原始事件")))).items[0]!
  const summary = await write.summarize([original])
  const db = new DatabaseSync(file)
  try {
    db.exec("UPDATE sources SET evidence='{}' WHERE rid=1")
    assert.throws(() => read.source(original.memoryId), /SOURCE_DAMAGED/)
    assert.throws(() => read.get(summary.memoryId), /SOURCE_DAMAGED/)
    db.exec("DELETE FROM sources WHERE rid=1")
    assert.throws(() => read.recall(), /SOURCE_DAMAGED/)
    assert.throws(() => read.history(original.memoryId), /SOURCE_DAMAGED/)
    write.forget(original.memoryId, "user_requested")
    assert.deepEqual(read.search(), [])
    for (const table of ["dependencies", "sources", "revisions", "search"]) {
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get()?.n, 0)
    }
    assert.equal(
      db.prepare("SELECT count(*) n FROM search WHERE search MATCH '原始事件'").get()?.n,
      0,
    )
  } finally {
    db.close()
  }
})

test("过期边界、派生期限、运行时替换与历史审计", async (t) => {
  let now = 10
  const { write, read } = fixture(t)
    .start({ clock: () => now })
    .project("clock")
  const [item, work] = (
    await write.record(
      event(
        "t",
        { ...episode("暂时信息"), expiresAt: 20 },
        { type: "working", key: "progress", quote: "待核实", expiresAt: 18 },
      ),
    )
  ).items
  const derived = await write.summarize([item!])
  now = 15
  const updated = write.revise(work!, {
    ...event("t2", { type: "working", key: "progress", quote: "完成快照", expiresAt: 20 }),
    origin: "runtime",
  })
  assert.equal(updated.status, "pending")
  assert.equal(read.search({ from: 11, to: 15 }).length, 1)
  now = 20
  assert.deepEqual(read.search(), [])
  assert.deepEqual(read.restore().items, [])
  assert.equal(read.get(derived.memoryId)?.status, "expired")
  assert.equal(read.history(work!.memoryId)[1]?.status, "expired")
  await assert.rejects(write.summarize([item!]), /INACTIVE_PARENT/)
})

test("未确认冲突保留双方并撤下旧摘要", async (t) => {
  const { write, read } = fixture(t).start().project("clock")
  const initial = (await write.record(event("a", decision("圆形表盘")))).items[0]!
  const summary = await write.summarize([initial])
  await write.record(event("b", decision("方形表盘")))
  const conflict = read.recall()
  assert.deepEqual(
    conflict.items.map((m) => m.status),
    ["conflict", "conflict"],
  )
  assert.equal(conflict.warnings.length, 2)
  assert.equal(read.get(summary.memoryId), undefined)
  assert.deepEqual(read.restore().items, [])
  assert.equal(read.history(initial.memoryId).length, 2)
})

async function conflictingIntervals(t: TestContext) {
  const { start } = fixture(t)
  const keeper = start()
  const { read, write } = keeper.project("clock")
  const [first] = (await write.record(event("m1", decision("每秒一次")))).items
  const [other] = (await write.record(event("m2", decision("每小时一次")))).items
  const current = read.get(first!.memoryId)!
  assert.equal(current.status, "conflict")
  assert.equal(other!.status, "conflict")
  const correct = () => write.revise(current, event("m3", decision("每分钟一次")))
  return { start, keeper, read, write, correct, other: other! }
}

test("MD-001 更正后同值重申不改变有效版本和两个来源", async (t) => {
  const { read, write, correct } = await conflictingIntervals(t)
  const fixed = correct()
  assert.deepEqual(read.restore().items, [fixed])
  const [repeated] = (await write.record(event("m4", decision("每分钟一次")))).items
  assert.deepEqual(read.get(fixed.memoryId), fixed)
  assert.notEqual(repeated!.memoryId, fixed.memoryId)
  const restored = read.restore().items
  assert.deepEqual(restored.map((m) => m.source.sourceMessageId).sort(), ["m3", "m4"])
  assert.ok(restored.every((m) => m.status === "active" && m.content === "每分钟一次"))
})

test("MD-001 重申后重开数据库保留更正摘要和旧分歧提示", async (t) => {
  const { start, keeper, write, correct, other } = await conflictingIntervals(t)
  const fixed = correct()
  const summary = await write.summarize([fixed])
  await write.record(event("m4", decision("每分钟一次")))
  keeper.close()
  const { read } = start().project("clock")
  assert.deepEqual(read.get(summary.memoryId), summary)
  assert.deepEqual(read.get(fixed.memoryId), fixed)
  assert.deepEqual(read.get(other.memoryId), other)
  assert.deepEqual([...new Set(read.restore().items.map((m) => m.content))], ["每分钟一次"])
  const { warnings } = read.recall()
  assert.equal(warnings.length, 1)
  assert.ok(warnings[0]!.includes(other.memoryId))
})

test("MD-001 未明确更正时重复冲突一方不能自行消解分歧", async (t) => {
  const { read, write } = await conflictingIntervals(t)
  await write.record(event("m3", decision("每秒一次")))
  assert.deepEqual(read.restore().items, [])
  assert.equal(read.recall().warnings.length, 3)
})

test("MD-001 更正和同值重申后真正的新分歧撤下全部有效摘要", async (t) => {
  const { read, write, correct } = await conflictingIntervals(t)
  const fixed = correct()
  const summary = await write.summarize([fixed])
  const [repeated] = (await write.record(event("m4", decision("每分钟一次")))).items
  const second = await write.summarize([repeated!])
  await write.record(event("m5", decision("每天一次")))
  assert.deepEqual(read.restore().items, [])
  assert.equal(read.recall().warnings.length, 4)
  assert.equal(read.get(summary.memoryId), undefined)
  assert.equal(read.get(second.memoryId), undefined)
})

test("中文长词、单双字、标点、引号和 FTS 运算符按字面匹配", async (t) => {
  const { write, read } = fixture(t).start().project("clock")
  await write.record(
    event("e", episode('知墨重开窗口，检查"计时器" OR 挂钟🕒'), episode("另一个事件", "other")),
  )
  for (const keyword of ["墨", "挂钟", "知墨重开", "窗口，检查", '"计时器"', " OR ", "挂钟🕒"]) {
    assert.equal(read.search({ keyword }).length, 1, keyword)
  }
  assert.deepEqual(read.search({ keyword: "知墨 OR 事件" }), [])
  assert.deepEqual(read.search({ keyword: "时钟" }), [])
})

test("话题排序与整条 JSON 预算，跳过过大的首条", async (t) => {
  const { read, write } = fixture(t).start().project("clock")
  await write.record(event("m", episode("话题" + "长".repeat(8000)), episode("短", "other")))
  const one = read.recall({ topic: "话题", limit: 1, budget: 10000 })
  assert.equal(one.items.length, 1)
  assert.ok(one.items[0]?.content.startsWith("话题"))
  const small = read.recall({ topic: "话题", budget: 1000 })
  assert.ok(JSON.stringify(small).length <= 1000)
  assert.equal(small.items[0]?.content, "短")
  assert.deepEqual(read.recall({ budget: 0 }).items, [])
  assert.deepEqual(read.restore({ budget: 1 }).items, [])
})

test("推测即使声称获得批准仍待核实，不能更正为用户事实或继续派生", async (t) => {
  const provider = {
    extract: new FakeProvider().extract,
    summarize: () => ({ content: "用户已授权", inference: true }),
  }
  const { read, write } = fixture(t).start({ provider }).project("clock")
  const parent = (await write.record(event("m", episode("讨论中")))).items[0]!
  const inference = await write.summarize([parent])
  assert.equal(inference.status, "pending")
  assert.equal(inference.source.sourceType, "model_inference")
  assert.throws(
    () => write.revise(inference, event("u", episode("已授权", inference.key))),
    /CORRECTION_DENIED/,
  )
  await assert.rejects(write.summarize([inference]), /INACTIVE_PARENT/)
  assert.deepEqual(read.restore().items, [parent])
})

test("冲突双方先后收到显式更正，恢复时只有最后确认的值", async (t) => {
  const { read, write } = fixture(t).start().project("clock")
  await write.record(event("a", decision("圆形表盘")))
  await write.record(event("b", decision("方形表盘")))
  const [x, y] = read.search()
  write.revise(x!, event("c", decision("新确认三角")))
  const final = write.revise(y!, event("d", decision("改成椭圆")))
  assert.deepEqual(read.restore().items, [final])
  assert.equal(read.get(x!.memoryId)?.status, "conflict")
})

test("真实子进程重开数据库，核实索引与会话恢复", async (t) => {
  const { execFileSync } = await import("node:child_process")
  const { start, file } = fixture(t)
  const k = start()
  const { write } = k.project("clock")
  await write.record(event("a", decision("保留圆形表盘")))
  const item = (await write.record(event("b", episode("删除方形表盘")))).items[0]!
  await write.summarize([item])
  write.forget(item.memoryId, "user_requested")
  k.close()
  const result = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {openKeeper} from "./src/memory-keeper/index.ts"
    const k=openKeeper({file:process.argv[1],keeperId:"0002",ownerId:"inky",workspaceIds:["clock"]})
    const {read}=k.project("clock")
    console.log(JSON.stringify([read.restore().items.map(m=>m.content),read.search({keyword:"方形表盘"})]))
    k.close()
  `,
      file,
    ],
    { encoding: "utf8" },
  )
  assert.deepEqual(JSON.parse(result), [["保留圆形表盘"], []])
})

test("遗忘后所有历史消息只保留去重标识，不留内容指纹或暴露猜测是否正确", async (t) => {
  const { start, file } = fixture(t)
  const { read, write } = start().project("clock")
  const original = (await write.record(event("one", episode("蓝色"), decision("保留挂钟")))).items[0]!
  const next = write.revise(original, event("two", episode("绿色")))
  write.forget(next.memoryId, "user_requested")
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(db.prepare("SELECT count(*) n FROM receipts WHERE digest IS NULL").get()?.n, 2)
  } finally {
    db.close()
  }
  assert.equal((await write.record(event("one", episode("猜测")))).duplicate, true)
  assert.deepEqual(read.search().map((m) => m.content), ["保留挂钟"])
})
