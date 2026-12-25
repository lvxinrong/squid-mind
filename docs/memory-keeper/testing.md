# 第一阶段验证记录

环境为 Node.js 24.9.0、SQLite 3.50.4、pnpm 10.24.0、TypeScript 5.9.3。测试只使用合成事件和临时数据库，不读取真实聊天记录。运行时会显示 node:sqlite 实验性警告。

```sh
node -v
pnpm install --frozen-lockfile
pnpm check
pnpm demo
```

使用 nvm 时可先在仓库根目录执行 `nvm use`。临时副本首次启动的 shell 默认使用 Node 23.11.0，其内置 SQLite 缺少 FTS5，初始化失败。切换到指定的 24.9.0 通过。项目包含 .nvmrc，打开数据库时也会检查 FTS5。

## 实际结果

| 检查 | 工作区 | 独立临时副本 |
| --- | --- | --- |
| pnpm typecheck | 通过 | 通过 |
| pnpm test | 31 通过，0 失败，0 跳过 | 31 通过，0 失败，0 跳过 |
| pnpm build | 通过 | 通过 |
| pnpm check | 通过 | 通过 |
| pnpm demo | 通过 | 通过 |

独立复验复制清单中的文件，不复制 .git、node_modules、dist、数据库或环境配置。从 pnpm 本机缓存用 `pnpm install --offline --frozen-lockfile` 安装，再执行组合检查与演示。另通过包导出入口加载生成的 JavaScript，写入、检索、恢复一条挂钟决定，并用独立 TypeScript 消费者检查声明。

演示中，挂钟更新周期从每秒更正为每分钟，旧版状态为 superseded。重新打开后，已遗忘的表盘及摘要命中数为 0。恢复结果包含一个偏好、一个当前决定和一个待核实问题，canExecute 为 false。

## 永久用例

| 文件 | 重点 |
| --- | --- |
| [behavior.test.ts](../../test/behavior.test.ts) | A 混合决定与设想，B 暂缓条件，C 旧决定替代，D 无授权继承，E 员工隔离，F 完整遗忘链，G 越权候选拒绝 |
| [policy.test.ts](../../test/policy.test.ts) | 项目权限、个人范围、来源、空值和超长输入、非法结构、篡改提取副本、人格约束 |
| [storage.test.ts](../../test/storage.test.ts) | 重启及子进程、多连接幂等与过时版本、事务故障注入、来源缺损、过期、冲突、中文、预算、推测、删除和资源释放 |

用 SQLite 触发器在第二条来源插入时主动失败，核对正文、来源、索引、凭据均为空，再重投同一事件。并发测试使用两个真实连接及确定性交错，覆盖读到同一版后竞争更正、等待模型时另一连接删除父记录。未验证长时间并发负载或断电恢复。

A、B 等用例由合成宿主明确给出片段和确认范围。FakeProvider 证明协议和规则能正确保留这种区别。没有测量真实模型理解自然语言、判断用户意图或生成可靠摘要的能力。

## MD-001 第二轮回归

第一轮 27 项项目测试全部通过，独立验收发现更正后再次确认相同值会误触发冲突。执行以下命令可单独复验新增的 4 项永久测试。

```sh
node --test --test-name-pattern=MD-001 test/storage.test.ts
```

| 合成事件 | 关键断言 |
| --- | --- |
| 每秒与每小时冲突，更正为每分钟，再确认每分钟 | 更正版不变，恢复保留两个独立的每分钟来源 |
| 更正后生成摘要，再次确认并重启 | 摘要及父版本仍可查，旧分歧提示仍指向每小时记录 |
| 未更正时重复每秒 | 三条均提示冲突，恢复无有效决定 |
| 更正、重申后再提出每天 | 四条均提示冲突，两份此前有效的摘要均被撤下 |

修复前新增用例 1 过 3 失败，修复后 4 项通过。独立验收脚本及复验记录保存在 MD-001 黑板，项目测试不依赖黑板文件。

## 第一阶段交付清单

共 29 个源文件、配置及文档。以下路径相对于仓库根目录。dist 和 node_modules 可重新生成，不计入交付清单。

```text
.gitignore
.nvmrc
README.md
docs/memory-keeper/architecture.md
docs/memory-keeper/behavior.md
docs/memory-keeper/memory-model.md
docs/memory-keeper/roadmap.md
docs/memory-keeper/storage.md
docs/memory-keeper/testing.md
examples/offline.ts
package.json
pnpm-lock.yaml
roles/memory-keeper/BEHAVIOR.md
roles/memory-keeper/ROLE.md
roles/memory-keeper/SOUL.md
src/memory-keeper/identity/keeper.ts
src/memory-keeper/index.ts
src/memory-keeper/memory/model.ts
src/memory-keeper/policy/validation.ts
src/memory-keeper/retrieval/read.ts
src/memory-keeper/service/writer.ts
src/memory-keeper/storage/database.ts
src/memory-keeper/storage/ledger.ts
test/behavior.test.ts
test/fixtures.ts
test/policy.test.ts
test/storage.test.ts
tsconfig.build.json
tsconfig.json
```
