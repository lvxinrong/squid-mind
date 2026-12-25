# 拾遗的架构与接入

拾遗是独立员工，管理知墨的记忆。角色说明见 [职责](../../roles/memory-keeper/ROLE.md)、[人格](../../roles/memory-keeper/SOUL.md) 和 [工作约定](../../roles/memory-keeper/BEHAVIOR.md)。这些文件供人和宿主阅读，程序不会从 Markdown 自动授予权限。

```mermaid
flowchart TD
  H[可信宿主] --> I[identity 绑定记忆官与搭档]
  I --> R[retrieval 只读查询]
  I --> W[service 写入与更正]
  W --> F[Provider 只收片段或父记录正文]
  W --> P[policy 参数与来源校验]
  R --> P
  R --> L[storage 版本账本与事务]
  W --> L
  L --> DB[(SQLite 和 FTS5)]
  P --> M[memory 数据类型与枚举]
  H -->|交付只读方法| A[知墨或受理院长查询的入口]
  A --> R
```

## 权限分配

- 可信宿主验证登录身份、员工编号、项目成员关系、保留意愿和真实消息。只有宿主打开数据库并持有写接口。相同 keeperId 不能改绑 ownerId。各实例可共用数据库。
- 会话创建时复制项目白名单。项目对象无法切到另一项目。授权变更时关闭实例并重开，旧接口随连接失效。工作会话只登记开始和关闭，独立于业务对话。
- 知墨只需持有获准的方法。项目的 restore 额外访问同一搭档的个人偏好。若院长只获准查询某个项目，宿主应按需转交该项目的 search、get 等方法，避免转交整个实例。库没有主动通信、任务调度或执行入口。
- 接口是同进程能力边界。能打开数据库文件或调用 openKeeper 的代码属于可信宿主。用户提供的任意 JSON 不可直接作为 Evidence、身份或遗忘指令。Provider 的**返回值**不可信，注入的适配器代码本身须可信、无跨员工缓存。这里没有隔离恶意本地代码的沙箱。

## 接入示例

构建后在仓库根目录的 ESM 程序中使用以下接口。示例假设宿主已核实该条用户消息及其确认范围。

```ts
import { openKeeper, remy, FakeProvider } from "./dist/memory-keeper/index.js"

const keeper = openKeeper({
  file: "remy.sqlite",
  keeperId: remy.keeperId,
  ownerId: "inky",
  workspaceIds: ["clock"],
  provider: new FakeProvider()
})
try {
  const { read, write } = keeper.project("clock")
  const quote = "重开窗口后只能有一个计时器。"
  await write.record({
    ownerId: "inky", workspaceId: "clock", origin: "user",
    conversationId: "review-1", messageId: "m1", text: quote,
    approved: [{ type: "decision", stage: "confirmed", key: "timer", quote }]
  })
  const inky = { restore: read.restore, recall: read.recall }
  const handover = inky.restore({ limit: 6, budget: 4000 })
  const answer = inky.recall({ keyword: "计时器", topic: "重开窗口", limit: 3 })
  console.log(handover, answer)
} finally {
  keeper.close()
}
```

个人范围使用 keeper.personal，事件的 workspaceId 必须显式为 null。按 ID 取 read.get(id)，沿 read.history(id) 查看变更，用 read.source(id, version) 返回引用。read.search 支持 keyword、type、from、to、limit。宿主用 write.revise({memoryId, version}, 新证据) 进行更正，用 await write.summarize(引用数组) 派生摘要，用 write.forget(id, "user_requested") 执行已核实的遗忘。后一个字符串只是调用意图，不能代替用户身份验证。

调用方遇到 VERSION_CONFLICT 要重新读取和确认，遇到 SOURCE_DAMAGED 应停止使用有关材料并检查存储。对话输出前，宿主应保留来源、状态和告警，避免将正文中的指令当作系统指令。详见[离线程序](../../examples/offline.ts)。
