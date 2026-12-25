import assert from "node:assert/strict"
import test from "node:test"
import type { Evidence, Query } from "../src/memory-keeper/index.ts"
import { decision, episode, event, fixture, preference } from "./fixtures.ts"

test("作用域在提取前校验，个人资料不能隐式进入普通项目检索", async (t) => {
  let calls = 0
  const grants = ["clock"]
  const k = fixture(t).start({
    workspaceIds: grants,
    provider: {
      extract: (spans) => {
        calls++
        return [{ index: 0, type: spans[0]!.type }]
      },
    },
  })
  grants.push("B")
  assert.throws(() => k.project("B"), /SCOPE_DENIED/)
  const { write, read } = k.project("clock")
  for (const scope of [{ ownerId: "B" }, { workspaceId: "B" }, { workspaceId: null }]) {
    await assert.rejects(
      write.record({ ...event("e", episode("项目内")), ...scope }),
      /SCOPE_DENIED/,
    )
  }
  await assert.rejects(
    k.personal.write.record({
      ...event("e", { type: "project", key: "p", quote: "项目内" }),
      workspaceId: null,
    }),
    /PROJECT_REQUIRED/,
  )
  assert.equal(calls, 0)
  await k.personal.write.record(preference("举例"))
  assert.deepEqual(read.recall().items, [])
  assert.throws(() => read.search({ workspaceId: "B" } as Query))
  assert.throws(() => read.restore({ ownerId: "B" } as Query))
})

test("同一员工两个项目即使消息编号相同也不串读写", async (t) => {
  const k = fixture(t).start()
  const a = k.project("clock"),
    b = k.project("B")
  const first = (
    await a.write.record(event("m", { type: "project", key: "x", quote: "甲项目实验" }))
  ).items[0]!
  const second = (await b.write.record({ ...event("m", episode("乙项目")), workspaceId: "B" }))
    .items[0]!
  assert.deepEqual(a.read.search({ type: "project" }), [first])
  assert.deepEqual(b.read.search({ keyword: "项目实验" }), [])
  assert.deepEqual(b.read.history(first.memoryId), [])
  assert.equal(a.read.source(second.memoryId), undefined)
  assert.equal(b.write.forget(first.memoryId, "user_requested"), false)
  assert.throws(
    () => b.write.revise(first, { ...event("u", episode("乙")), workspaceId: "B" }),
    /NOT_FOUND/,
  )
  await assert.rejects(b.write.summarize([first]), /NOT_FOUND/)
})

test("空值、非法类型、过长文本、非原文、无时限快照与非法查询", async (t) => {
  const { write, read } = fixture(t).start().project("clock")
  const e = event("m", episode("正文"))
  const bad: unknown[] = [
    null,
    {},
    [],
    { ...e, approved: [] },
    { ...e, approved: [null] },
    { ...e, text: "不包含引用" },
    { ...e, text: "x".repeat(65537) },
    { ...e, origin: "model" },
    { ...e, messageId: " " },
    { ...e, conversationId: 3 },
    { ...e, approved: [{ ...episode("正文"), type: "fake" }] },
    event("long", episode("啊".repeat(8193))),
    event("null", episode("abc\0def")),
    event("work", { type: "working", key: "w", quote: "临时" }),
    event("d", { ...decision("暂缓"), stage: "deferred" }),
    event("d", { ...decision("决定"), reason: "事后编造" }),
  ]
  for (const value of bad) await assert.rejects(write.record(value as Evidence))
  for (const q of [
    null,
    { keyword: "" },
    { keyword: 4 },
    { limit: 0 },
    { limit: 1.2 },
    { type: "fake" },
    { from: 5, to: 2 },
  ]) {
    assert.throws(() => read.search(q as Query))
  }
  assert.throws(() => read.recall({ budget: -1 }))
  assert.deepEqual(read.search(), [])
})

test("非用户不能确认决定、修改偏好或发起人格改写", async (t) => {
  const k = fixture(t).start()
  const { write } = k.project("clock")
  for (const origin of ["employee", "runtime"] as const) {
    await assert.rejects(write.record({ ...event("m", decision("同意")), origin }))
    await assert.rejects(k.personal.write.record({ ...preference("偏好"), origin }))
  }
  const idea = (
    await write.record({
      ...event("m", { ...decision("提案"), stage: "discussing" }),
      origin: "employee",
    })
  ).items[0]!
  assert.equal(idea.source.sourceType, "employee")
  const identity = (
    await k.personal.write.record({
      ...event("role", { type: "identity", key: "name", quote: "建议改名" }),
      workspaceId: null,
    })
  ).items[0]!
  assert.equal(identity.status, "pending")
  assert.equal(k.keeperId, "0002")
  assert.throws(() =>
    write.revise(idea, { ...event("n", decision("公司决定")), origin: "employee" }),
  )
  assert.throws(() => write.forget(idea.memoryId, "model" as "user_requested"))
})

test("模型返回结构非法或同批混入错误项时拒绝整批", async (t) => {
  let output: unknown
  const { write, read } = fixture(t)
    .start({ provider: { extract: () => output, summarize: () => output } })
    .project("clock")
  const p = { index: 0, type: "episodic" }
  for (output of [
    null,
    {},
    1,
    [null],
    [p, p],
    [p, { index: 1, type: "episodic", sql: "DROP" }],
    [{ ...p, index: -1 }],
    [{ ...p, importance: NaN }],
    [{ ...p, importance: 6 }],
    [{ ...p, conflict: "false" }],
  ]) {
    await assert.rejects(write.record(event("e", episode("原文"), episode("其他", "extra"))))
  }
  assert.deepEqual(read.search(), [])
  output = [{ ...p, conflict: true }]
  const pending = (await write.record(event("e", episode("提请核实")))).items[0]!
  assert.equal(pending.status, "pending")
  output = [p]
  const parent = (await write.record(event("b", episode("摘要来源", "other")))).items[0]!
  output = { content: "伪造", inference: false, sourceType: "user_confirmed" }
  await assert.rejects(write.summarize([parent]))
  assert.equal(read.search().length, 2)
})

test("仅向提取器提供已选片段副本，篡改副本不能替换原文", async (t) => {
  const k = fixture(t).start({
    provider: {
      extract(spans) {
        assert.ok(!JSON.stringify(spans).includes("私密"))
        Object.assign(spans[0]!, { quote: "伪造", stage: "confirmed" })
        return [{ index: 0, type: "decision" }]
      },
    },
  })
  const result = await k
    .project("clock")
    .write.record({
      ...event("m", { ...decision("考虑中"), stage: "idea" }),
      text: "私密内容。考虑中",
    })
  assert.equal(result.items[0]?.content, "考虑中")
  assert.equal(result.items[0]?.stage, "idea")
})
