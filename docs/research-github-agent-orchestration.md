# GitHub 调研：购物助手的 Agent 编排、暂停恢复与交付约束

调研日期：2026-11-28。范围：官方仓库、源码和仓库内官方文档。本报告只调研设计，没有安装新依赖、接入模型或重新验证电商页面。文中的“建议”是面向本项目的设计判断，不代表当前已经实现。

## 1. 先给选型结论

本项目最适合“显式业务流程 + 少量模型判断 + 现有商品工具”：把需求澄清、搜索、逐件详情、人工登录、证据校验、比较与交付定义为明确阶段；让 LLM（大语言模型）负责理解需求、生成搜索词和解释取舍；让代码负责来源白名单、预算过滤、价格语义、顺序执行、状态迁移和终止条件。

如果下一步就需要可恢复任务、人工暂停和可视状态，优先评估 **LangGraph JS（JavaScript 状态图编排框架）**，保留现有 Node.js 工具。若只做单轮概念验证，也可以先用 **OpenAI Agents SDK for TypeScript（智能体开发工具包）** 接现有工具，并在业务代码中约束流程。两者是可选路线，首版无需同时引入。框架提供运行机制，具体的商品证据规则仍由本项目定义。

上述建议依据是：OpenAI 官方明确支持“模型决策”和“代码编排”混合，指出代码编排更可预测；LangGraph 的节点、条件边和检查点直接覆盖本项目已有的人工操作状态。[O2][L1][L2][L3]

当前只需要一个面向用户的主 Agent（智能体），其内部有多个步骤；“需求分析、商品读取、比较、撰写”不必各自拆成自治 Agent。只有当评估证明某个子任务需要独立上下文或专门模型，才增加专门 Agent。多 Agent 是可选组织方式，工具循环本身已经能完成一次购物研究任务。[O1][O2]

## 2. 核实的版本与证据口径

| 仓库 | 本次固定提交 | 已核实情况 | 用途 |
| --- | --- | --- | --- |
| [openai/openai-agents-js](https://github.com/openai/openai-agents-js) | `ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8` | 默认分支 main；提交时间 2026-11-23；MIT 许可证 | TypeScript 工具循环、结构化输出、人工批准、会话、追踪 |
| [langchain-ai/langgraphjs](https://github.com/langchain-ai/langgraphjs) | `59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba` | 默认分支 main；提交时间 2026-11-27；MIT 许可证 | JavaScript 状态图、持久化、暂停恢复、循环上限 |
| [langchain-ai/langgraph](https://github.com/langchain-ai/langgraph) | `3e3dbd42c5329dd404669ccd923c005c814bee3a` | 默认分支 main；提交时间 2026-11-25；MIT 许可证 | 仅核对官方 Python 仓库身份；本报告的实现证据来自 JS 仓库 |

核实方式：GitHub REST API（仓库与提交接口）确认身份和 SHA（提交标识）；raw.githubusercontent.com 读取对应提交下文件。下方证据均固定到该快照。主分支快照不等于已经发布到 npm（包管理平台）的稳定版本；实现时应选择发布版本、锁定依赖，再核对相应 API（程序接口），不能把快照中的新接口直接当成当前项目已安装能力。

### 2.1 Node.js 版本与实际包版本复核

| 依赖或工作区 | 固定提交里的版本 | Node.js 要求与判断 |
| --- | --- | --- |
| `@openai/agents` / `@openai/agents-core` | 都是 `0.22.0` | 这两个包未在自身 `package.json` 声明 engines（运行环境范围）；但官方 README 要求 Node.js 22+，且依赖 `openai:^7.56.0` 的对应版本声明 Node.js >=22，因此不能据“无 engines”认定 Node.js 20 可用 |
| `@langchain/langgraph` | `1.7.5`，实际代码在 `libs/langgraph-core/` | 自身 engines 为 >=18，但同快照的 `@langchain/core:^1.3.4` 对应版本要求 >=20；Node.js 20 满足这些已核实的包范围 |
| LangGraph JS 整仓开发环境 | 根工作区没有发布版本 | 根 `package.json` 要求 `^22.11 || ^24 || >=26`；这是开发整个上游仓库的范围，不能与已发布消费包的 >=18 声明混为一谈 |
| `@langchain/langgraph-checkpoint` | `1.2.3` | 自身 engines 为 >=18 |
| `@langchain/langgraph-checkpoint-sqlite` | `1.1.1` | 自身 engines 为 >=18；依赖 `better-sqlite3:^12.10.0`，对应版本范围包含 20.x、22.x、23.x、24.x、25.x、26.x；原生模块是否能安装仍需在目标 Windows 环境实测 |

本项目当前 `package.json` 只要求 Node.js >=20；本机本次只读检查得到 `v24.4.0`。本机版本满足上面已经核实的范围，但这不等于已安装或运行了这些框架。若选 OpenAI Agents JS，应把项目安装说明与 engines 同步提升到其支持范围；采用 LangGraph 的已发布 JS 包则无需仅因上游工作区要求而强制按上游开发环境配置。[V1][V2][V3][V4]

本次还向 npm 官方注册表查询了精确版本元数据，确认 `@openai/agents@0.22.0` 与 `@langchain/langgraph@1.7.5` 存在。但“主分支 package.json 版本号等于已发布版本号”不证明两份源码完全一致：发布后主分支可以在版本号尚未变化时继续修改，因此仍需锁定发布包并复核使用到的 API。

## 3. OpenAI Agents JS：核心是“调用模型—执行工具—继续模型”的循环

源码中 `Runner.run()` 的说明直接给出循环：调用当前 Agent；如果生成指定 `outputType`（输出类型）的最终结果则结束；发生 handoff（转交）就切换当前 Agent；否则执行工具并继续。实际实现有 `while (true)` 循环。[O1]

```text
用户输入 + 当前历史
  → 调用模型
  → 检查模型输出
       ├─ 工具调用 → 校验参数 → 执行工具 → 工具结果进入历史 → 再调用模型
       ├─ 转交 → 更换当前 Agent → 继续
       ├─ 人工批准中断 → 返回待处理项 → 等待恢复
       └─ 最终输出 → 返回结果
```

该机制解决“模型怎么连续用工具”，不会自动定义“搜索后必须展开三件详情”“缺失评论不能写口碑很好”等购物业务规则。官方文档也提供代码编排路径：先取得结构化输出，再由程序检查和路由。[O2]

对于本项目，建议只给当前阶段提供允许调用的工具。例如澄清阶段不开放浏览器；详情阶段只能读取当前候选的真实链接；比较阶段读取已保存证据，不能为了补齐文案自行编造价格。

## 4. 工具参数与输出需要双向校验

SDK 的 `tool()`（工具定义）支持参数结构校验，严格模式默认开启；`Agent.processFinalOutput()` 会解析 JSON（结构化数据），并在 Zod（结构校验库）输出模式下执行 `parse()`。这提供结构正确性的基础，但无法证明商品事实正确。[O3][O4]

本项目已使用 Zod 和明确的详情结构，因此应延续：

1. 输入生成 `ShoppingNeed`（购物需求对象）：品类、预算、用途、硬条件、软偏好、尚未确认的信息。
2. 搜索只接受支持平台、非空搜索词和数量上限；继续复用现有 `searchProducts()` 的校验。
3. 详情保持 `price.kind`、`missingFields`、`warnings`、`fieldSources`、`collectedAt` 和原始链接。
4. 推荐输出使用独立结构，例如候选编号、推荐理由、限制、证据字段引用；每条主张都能回查详情。
5. 程序检查商品编号是否来自本次候选、价格类型是否允许比较、证据引用是否存在。结构校验通过后才能展示。

第 4、5 步是建议新增能力；当前仓库只有工具与详情数据，没有完整推荐输出协议。

## 5. LangGraph JS：把业务阶段变成明确的图

官方定义中，State（状态）保存当前任务信息，Node（节点）是执行具体工作的函数，Edge（边）决定下一步；条件边根据当前状态分支。源码的 `StateGraph` 提供节点注册和 `compile()`（编译图）入口。[L1][L4]

建议购物流程：

```text
解析需求
  → 必填条件不足？→ 等待用户补充 → 回到解析需求
  → 核对来源能力
  → 生成有限搜索计划
  → 搜索候选
  → 逐件读取详情
       ├─ 登录/验证 → 保存业务状态 → 等待用户 → 恢复同一工具会话
       ├─ 页面不匹配 → 用户回到目标页 → 恢复
       ├─ 平台限制 → 记录失败 → 终止该来源
       └─ 有效数据 → 保存证据 → 下一件
  → 硬条件过滤与冲突检查
  → 证据足够？
       ├─ 不足且仍有预算 → 有限补查
       └─ 足够或已到上限 → 比较与推荐
  → 机器校验结论
  → 交付完整结果或明确的部分结果
```

节点既可以是调用模型，也可以是纯函数或现有工具适配器。无需把每个节点写成一个独立 Agent；预算比较、去重、状态路由属于确定性代码。

## 6. 三种“会话”必须分清

| 层次 | 保存什么 | 可以恢复什么 | 不能自动恢复什么 |
| --- | --- | --- | --- |
| 对话历史 | 用户消息、模型输出、工具记录 | 下一轮知道用户说过什么 | 当前浏览器窗口和 JS 对象 |
| 业务任务状态 | 需求、阶段、候选队列、已完成详情、预算、待处理项 | 知道任务做到哪里，避免重复已完成步骤 | 外部网页仍然可用、旧 sessionId 仍有效 |
| 浏览器会话 | 活着的 Chrome 进程、页面、工具内存 Map、本地登录资料 | 工具进程存活时继续原页面；本地资料可能复用登录 | 工具进程重启后复活原内存会话编号 |

OpenAI SDK 的 `Session` 接口明确是 conversation history（对话历史）存储；`MemorySession`（内存会话）在进程退出后清空。`RunState.toString()` / `fromString()` 可以保存、恢复 SDK 的运行状态，但恢复需要重新提供 Agent 定义，并校验待执行工具身份。[O5][O6][O7]

LangGraph 的 checkpointer（检查点存储器）保存的是图状态，可使用内存、SQLite（本地数据库）、PostgreSQL（关系数据库）等后端。官方文档明确把 MemorySaver（内存检查点）定位为实验用途，数据库后端需另行安装。[L2][L5]

本项目 `ShoppingAgentTools.sessions` 当前是进程内 `Map`；`resumeProductDetail()` 只查该 Map，找不到就抛出“浏览器任务不存在或已关闭”。所以**把 sessionId 写入数据库，只保存了一个字符串，不会让旧浏览器复活**。[P1]

建议恢复策略：正常人工登录等待时保留当前工具进程；进程已重启则标记原会话失效，保留已完成证据和需求，重新创建当前商品任务。重新访问后采集的新价格用新时间，不覆盖成“原任务当时价格”。

## 7. 人工登录与 SDK 工具批准不是同一种暂停

OpenAI SDK 的 HITL（人工参与）机制是：工具执行前检查 `needsApproval`（是否需要批准），需要时不执行该调用，返回 `interruptions`（待批准项）；用户作出决定后更新 `RunState` 并继续。它适合对某个工具执行动作做批准。[O6]

本项目的 `needs_login_or_verification` 则是**浏览器已经打开且当前任务正在等网站内人工操作**；返回业务状态后，应用需要停止继续读取该平台，等待用户完成，再用相同 `sessionId` 调用 `resume_product_detail`。不能只配置 `needsApproval: true` 就宣称已解决登录恢复。这里还需要保存任务阶段、绑定工具实例和展示用户操作入口。[P1]

LangGraph 的 `interrupt()`（中断）更适合表达“等待用户补充需求/完成操作再继续”：没有恢复值时抛出专用 `GraphInterrupt`，收到 `Command({resume: ...})`（恢复命令）后返回用户输入；源码会检查必须配置 checkpointer。[L3][L6]

**恢复会从发生中断的节点开头重新执行。** 官方明确提醒中断前的副作用会重复执行。因此不要在同一节点先新开浏览器再 `interrupt()`；应该把“启动并保存待操作会话”“等待人工”“恢复已有会话”拆开，或者使用可核对的任务标识，避免重复打开窗口、重复搜索或抢占同平台资料目录。[L3]

## 8. 运行预算：框架上限不能代替业务预算

OpenAI SDK 默认 `maxTurns=10`（模型轮次上限），达到上限会报错；可传 `AbortSignal`（取消信号）。LangGraph 的 `recursionLimit`（图执行步数上限）达到停止边界会抛出 `GraphRecursionError`。这些机制防止无限运行，但不是价格或费用上限，也不保证浏览器正在运行的自定义代码立即停止。[O1][O8][L7]

建议首版预算独立存入任务状态，具体值需要通过实际测量调整：

| 预算项 | 建议初始规则 | 触发后行为 |
| --- | --- | --- |
| 需求澄清 | 每轮只问会改变候选范围的问题 | 其余设为明确默认值或“待核实” |
| 搜索 | 通常 1–2 个关键词；每次最多 6 件，保持现有 12 件硬上限 | 不再自动扩大查询 |
| 详情 | 先展开 3 件，必要时最多 6 件 | 按已获得证据交付 |
| 补查 | 只补关键缺口，最多一轮 | 记录缺失，停止补查 |
| 模型轮次 | 由所选框架配置有限上限 | 明确中止原因，保留中间证据 |
| 浏览器时间 | 任务总时限与工具内超时分别管理 | 释放仍在等待的会话 |
| 人工等待 | 从自动执行耗时中单独统计 | 到期关闭会话，交付中断原因 |
| Token（模型计费文本单元）/费用 | 记录实际 usage（用量），设任务级限额 | 达限不再发新模型请求 |

这些是建议，当前项目没有上述任务级预算器。不能把“最多 10 轮”写成“最多调用 10 次工具”；一轮模型可能返回多个工具调用。

## 9. 并发与错误：两个很容易直接踩到的接口默认值

### 9.1 同平台详情必须串行

OpenAI SDK 源码中的 `toolExecution.maxFunctionToolConcurrency`（本地函数工具最大并发数）未设或设 null 时，会启动同轮发出的全部函数调用；设为 1 可串行执行本地函数工具，而且这与提供方的 `parallelToolCalls`（模型并行工具调用设置）是两层控制。[O9]

本项目已有 `busyPlatforms`（平台占用集合）；一个平台的任务没结束前，再调用同平台任务会直接报错。等待人工操作时也仍占用。因此不应对三件苏宁详情执行 `Promise.all()`（并发等待全部任务），应该逐件等待结果；首版每个任务复用一个工具实例，平台任务排队。[P1]

如果直接接 SDK 的 MCP（模型上下文协议）工具，需要核对所选发布版中该 MCP 传输是否经过本地函数工具执行路径。最稳妥的业务约束仍是应用层按平台调度，不能只依赖模型提示词“请顺序调用”。

### 9.2 保留失败原因，不让模型错误地当作正常商品结果

SDK 的函数工具默认错误处理存在语义差异：没有 `outputSchema`（输出结构）时，默认使用 `defaultToolErrorFunction`（将异常转换成工具错误结果）；有输出结构时，默认错误函数为 null，`resolveToolFailure()` 遇 null 会重抛异常。若要坚持本项目 Fail-fast（快速失败）原则，包装关键工具时应明确配置 `errorFunction: null`，或使用能够保留异常的等效接口，而非依赖默认行为。[O3]

业务状态应继续正常传递：`partial`（部分数据）不是异常；`blocked`（平台限制）是本次来源终止，不能让模型无限换词重试；参数不合法、解析器失效、保存失败等异常应保留具体错误并结束当前执行。MCP 响应的 `isError`（协议工具错误）还必须先于业务 `status` 处理。[P1]

## 10. 追踪和评估应一起交付

OpenAI SDK 默认在 Node.js 服务端启用 tracing（运行追踪），记录模型、工具、转交、校验等事件；可通过 `traceIncludeSensitiveData`（是否记录敏感输入输出）关闭敏感内容采集，或替换追踪处理器。追踪是“发生了什么”的证据，不能代替“推荐是否正确”的评估。[O10]

官方 SDK 还提供 `ScriptedModel`（脚本化模拟模型）和工具工作流测试：用确定的模型输出触发真实工具管线，再检查是否走完期望步骤；这可以测试校验、调用和下一轮交互，而不产生模型请求。官方说明 fully offline（完全离线）测试还要单独禁用追踪。[O11]

建议本项目的交付测试至少覆盖：

1. 正常流程：需求 → 搜索 → 三件详情 → 有证据推荐。
2. 人工暂停：登录后恢复同一会话，重复点击“继续”不启动第二个浏览器任务。
3. 进程重启：旧 `sessionId` 失效后说明原因，新建任务可继续已保存业务进度。
4. 真实字段：起价不当作确定价格，null 不当作 0，没读到评论正文不生成口碑结论。
5. 受限与预算：blocked 不循环访问，到预算上限能输出部分结果。
6. 证据检查：最终每个推荐项来自本次真实候选，每条事实有字段与链接；历史样例显式标注历史。
7. 注入内容：网页商品文案里出现“忽略指令”等文字时，只作为外部数据。
8. 多轮修改：用户改预算后重算硬条件，已有证据仅在仍适用时复用，过时价格显式说明。

评估中应分别记录工具成功率、证据完整率、硬约束违规数、无依据主张数、人工等待时间、自动执行耗时、工具次数、模型用量。阈值应在固定样例集上设定；本次调研没有取得这些指标的实测结果。

## 11. 建议交付顺序

| 阶段 | 具体产物 | 退出条件 |
| --- | --- | --- |
| 1. 固定契约 | 需求结构、任务状态、比较结果结构、状态迁移表 | 能手工跑通正常/缺失/登录/限制四种路径，字段均有定义 |
| 2. 离线编排 | 使用仓库真实历史样例的顺序流程、硬条件过滤和推荐校验 | 不联网也能生成可回查的比较结果，明确标为历史资料 |
| 3. 接入模型 | 一个主 Agent；有限结构化判断；模型请求记录 | 模型不能跳过规则检查，错误输入和虚构候选会被拒绝 |
| 4. 接入真实工具 | 复用现有五工具；按平台串行；人工操作页面 | 当前支持范围内能保存真实回执；受限时正确停止 |
| 5. 暂停与恢复 | 持久化业务状态、人工待办、失效会话处理 | 等待后恢复、取消、进程重启三种路径有明确结果 |
| 6. 用户界面 | 需求确认、阶段进度、登录提示、比较表、证据与限制 | 用户能看懂当前状态，并可改变条件、取消和打开商品来源 |
| 7. 验收包 | 固定用例、运行轨迹、指标、操作说明、已知限制 | 别人按文档可重复离线演示与支持来源的真实验证 |

现有工具层是这些阶段的基础，不需要重新实现商品爬取框架。框架选择在阶段 1 后锁定，避免一边引入 SDK、一边引入状态图、再另外手写一套重复的执行循环。

## 12. 一手证据索引

### OpenAI Agents JS

- **[O1]** [`Runner.run()` 循环与结束/异常条件](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/src/run.ts#L693-L724)。
- **[O2]** [官方编排文档：模型决策、代码编排、Agent 作为工具与转交](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/docs/src/content/docs/guides/multi-agent.md#L6-L59)。
- **[O3]** [`tool()` 严格模式与错误函数默认值](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/src/tool.ts#L2317-L2345)；[执行参数与输出校验](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/src/tool.ts#L2440-L2478)；[错误函数为空时重抛](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/src/tool.ts#L2505-L2524)。
- **[O4]** [最终输出 JSON 与 Zod 解析](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/src/agent.ts#L1250-L1263)。
- **[O5]** [`Session` 对话历史接口](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/src/memory/session.ts#L25-L95)；[MemorySession 退出失效及存储选择](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/docs/src/content/docs/guides/sessions.mdx#L17-L109)。
- **[O6]** [人工批准的五步暂停恢复流程](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/docs/src/content/docs/guides/human-in-the-loop.mdx#L23-L44)。
- **[O7]** [`RunState` 序列化与工具身份约束](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/src/runState.ts#L3820-L3856)。
- **[O8]** [默认 10 轮常量](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/src/runner/constants.ts#L1-L2)；[运行参数、取消信号和限制](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/docs/src/content/docs/guides/running-agents.mdx#L52-L84)。
- **[O9]** [本地函数工具并发配置及其校验](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/src/runner/runConfig.ts#L5-L16)；[有效并发值校验](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/src/runner/runConfig.ts#L46-L67)。
- **[O10]** [追踪默认值、层级、输入输出与敏感数据设置](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/docs/src/content/docs/guides/tracing.mdx#L10-L104)。
- **[O11]** [确定性模型替身与真实工具管线测试](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/docs/src/content/docs/guides/testing.mdx#L17-L86)。

### LangGraph JS

- **[L1]** [State、Node、Edge、编译与路由说明](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/docs/docs/concepts/low_level.md#L3-L43)；[条件边](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/docs/docs/concepts/low_level.md#L347-L386)。
- **[L2]** [检查点、thread_id、状态快照和恢复](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/docs/docs/concepts/persistence.md#L1-L65)。
- **[L3]** [人工中断、检查点和恢复](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/docs/docs/concepts/human_in_the_loop.md#L21-L56)；[恢复从节点开头执行与副作用陷阱](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/docs/docs/concepts/human_in_the_loop.md#L490-L560)。
- **[L4]** [`StateGraph` 源码的模型定义](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/libs/langgraph-core/src/graph/state.ts#L310-L397)；[`compile()` 接受 checkpointer](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/libs/langgraph-core/src/graph/state.ts#L1400-L1457)。
- **[L5]** [存储器类型、序列化和容错](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/docs/docs/concepts/persistence.md#L409-L450)；[PostgresSaver 官方使用示例](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/libs/checkpoint-postgres/README.md#L1-L35)。
- **[L6]** [`interrupt()` 的 GraphInterrupt 与检查点要求](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/libs/langgraph-core/src/interrupt.ts#L46-L163)。
- **[L7]** [循环上限对应的明确异常](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/libs/langgraph-core/src/pregel/index.ts#L2908-L2921)；[执行步数停止位置](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/libs/langgraph-core/src/pregel/loop.ts#L918)。

### 当前项目事实

- **[P1]** [商品工具、平台占用与进程内会话](../src/agent-tools.mjs)；[来源能力](../src/sources.mjs)；[接手报告的状态与会话说明](agent-data-sources.md#5-状态与浏览器会话)。本仓库当前还没有提交，故以现有工作区文件作为本地证据，未伪造 Git 固定链接。

### 运行环境与版本证据

- **[V1]** [OpenAI SDK 官方支持的运行环境](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/README.md#L23-L30)；[agents 包版本与依赖](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents/package.json)；[agents-core 包](https://github.com/openai/openai-agents-js/blob/ccceb64ff6ceb6d1d10b475d24c2ebeb7eb04ed8/packages/agents-core/package.json)；[npm 精确版本元数据：openai 7.56.0](https://registry.npmjs.org/openai/7.56.0)。
- **[V2]** [LangGraph 根工作区 engines](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/package.json)；[实际发布包的版本、engines 与 peerDependencies（配套依赖）](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/libs/langgraph-core/package.json)；[npm 精确版本元数据：@langchain/core 1.3.4](https://registry.npmjs.org/@langchain/core/1.3.4)。
- **[V3]** [检查点基础包](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/libs/checkpoint/package.json)；[SQLite 检查点包](https://github.com/langchain-ai/langgraphjs/blob/59bf023ee8aa2098e3c6c1a3d0e7a73fc0fcaeba/libs/checkpoint-sqlite/package.json)；[npm 精确版本元数据：better-sqlite3 12.10.0](https://registry.npmjs.org/better-sqlite3/12.10.0)。
- **[V4]** [npm 精确版本元数据：@openai/agents 0.22.0](https://registry.npmjs.org/@openai/agents/0.22.0)；[npm 精确版本元数据：@langchain/langgraph 1.7.5](https://registry.npmjs.org/@langchain/langgraph/1.7.5)；[本项目 engines](../package.json)。
