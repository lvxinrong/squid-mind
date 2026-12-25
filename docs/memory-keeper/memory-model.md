# 六类记忆与生命周期

| type | 作用域 | 留存与使用 |
| --- | --- | --- |
| identity 人格 | 个人 | 用户明确表达的人格约定或修订建议，始终待核实，不写角色文件 |
| user 用户 | 个人 | 经宿主核实的用户长期偏好。临时情绪、私人信息和敏感材料默认不送入 |
| episodic 情景 | 个人或单项目 | 有出处的经历，也承载明确标出模型来源的派生材料 |
| project 项目 | 单项目 | 目标、技术约定、设计依据与研究结果，保留消息引用 |
| working 工作 | 单项目 | 未决问题、摘要、待查回执和任务快照，必须有未来失效时间，始终待核实 |
| decision 决策 | 单项目 | 想法、讨论、确认、暂缓或否决，可追踪替代过程 |

## 记录结构

以 [TypeScript 声明](../../src/memory-keeper/memory/model.ts) 为准。

| 字段 | 语义 |
| --- | --- |
| keeperId、ownerId、workspaceId | 实例、被服务员工、项目。个人范围用 null，不能用空串或通配符 |
| memoryId、version、supersedesVersion | 随机 UUID、从 1 开始的版本、前一版编号。引用应携带 ID 和版本 |
| type、key、content | 类别、宿主分配的稳定主题键、经核实的逐字摘录或模型派生文本 |
| status、importance | 生命周期状态、1 至 5 级重要性。排序权重与来源可信度独立 |
| createdAt、updatedAt、expiresAt | Unix 毫秒整数。更正保留创建时间，失效时间可空，工作快照例外 |
| stage、reason、alternatives、reviewWhen | 决策阶段、理由、备选、重议条件。附加说明必须存在于同一摘录中 |
| source | sourceType、conversationId、sourceMessageId、parents。直接来源有消息定位，派生来源列出全部父版本 |

来源枚举区分 user_explicit（用户明示）、user_confirmed（用户确认决定）、runtime（运行时）、employee（员工）、model_summary（模型摘要）、model_inference（模型推测）。直接来源由宿主提供，程序检查原文包含关系。模型派生不携带用户消息身份，可逐层回溯父记录。模型推测强制 pending，不能再派生或直接更正成用户事实。

决策阶段为 idea、discussing、confirmed、deferred、rejected。暂缓必填 reviewWhen。员工和运行时仅能提出设想或讨论。旧决定保留原阶段，用 superseded 表示其历史地位。例如「曾确认，后被替换」可同时表达。active 表示记录仍有效，只有 stage 为 confirmed 且 active 才作为有效决定恢复。

```mermaid
stateDiagram-v2
    [*] --> active: 通过校验
    [*] --> pending: 快照、人格建议、推测或待核实
    [*] --> conflict: 同主题有分歧
    active --> conflict: 保留旧版并标记
    pending --> conflict: 发现分歧
    active --> expired: 到期
    pending --> expired: 到期
    conflict --> expired: 到期
    active --> superseded: 新版替代
    pending --> superseded: 新版替代
    conflict --> superseded: 明确更正
    expired --> superseded: 提供新证据后更新
    active --> [*]: 遗忘整条
    pending --> [*]: 遗忘整条
    conflict --> [*]: 遗忘整条
    expired --> [*]: 遗忘整条
    superseded --> [*]: 遗忘整条
```

图表示逻辑记录的变化。每次更正和首次冲突标记都会追加版本，旧版读取时显示 superseded。过期在读取时判定，条件为 expiresAt 小于或等于当前时间。按 ID 审计仍可看到已过期内容。真正的遗忘会删除整条版本链及所有依赖它的摘要。
