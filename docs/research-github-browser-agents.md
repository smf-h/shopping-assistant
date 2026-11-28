# GitHub 浏览器 Agent 流程调研：browser-use 与 Stagehand

调研日期：2026-11-28，北京时间。本文是购物助手流程设计的浏览器执行层专题；所有远程证据来自官方仓库，通过 GitHub API 和固定提交的原始源码核实。本文没有安装这两个框架，也没有操作电商登录、验证码或购买。

## 1. 结论先行

当前项目适合保留已有 `ShoppingAgentTools` 商品工具，在上面增加一个有明确状态、预算和证据校验的工具调用循环。可以借鉴 browser-use 的“保存中间结果、预留交付时间、区分执行完成与任务成功”，以及 Stagehand 的“观察与执行分离、工具共享一个持久会话、操作串行化、结果独立验收”。

两个仓库当前版本都发生过较大架构调整。不要把旧文章中的 browser-use 0.x 的 `Agent.pause()/resume()`，或者 Stagehand 旧版 `agent.execute()`，直接当成本次核实的当前接口。下面描述的是固定提交中的实现；不据此推断所有历史版本或未来版本。

| 项目 | 固定提交 | 仓库版本元数据 | 本次真正读取的实现 |
| --- | --- | --- | --- |
| [browser-use/browser-use](https://github.com/browser-use/browser-use) | `456ff150afb8fd09fc32db1a0d4d64bd85c505cd`，提交时间 2026-11-27 02:38:02 UTC | `pyproject.toml` 为 `1.0.9`，不是声称本次确认了该版本已发布 | `agent/service.py`、`agent/loop.py`、`agent/prompt.py`、`agent/views.py`、`agent/judge.py`、`MIGRATING.md` |
| [browserbase/stagehand](https://github.com/browserbase/stagehand) | `2290e72aeecea208ca9fe11c941c74b4480326f4`，提交时间 2026-11-27 21:35:12 UTC | `packages/sdk-ts/package.json` 为 `4.5.0`，同样只确认源码元数据 | TypeScript SDK（开发工具包）、扩展中的 act/observe/extract 服务、Facade（统一工具外观）及 Vercel AI SDK 集成、评估证据门槛 |

版本证据：[browser-use 元数据](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/pyproject.toml)、[Stagehand 元数据](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/sdk-ts/package.json)。

运行环境也要区分：browser-use 当前要求 Python `>=3.11,<4.0`；Stagehand SDK 要求 Node.js `>=22.18.0`，所读 Vercel 集成说明要求 Node.js 24+；本项目目前要求 Node.js 20+。两个仓库元数据许可均为 MIT。采用框架时需核对实际安装版本与运行环境，本次没有升级项目依赖。

## 2. browser-use：当前是写代码的浏览器 Agent

### 2.1 一次任务的实际控制流

```text
用户任务 + 可选输出结构 + 浏览器配置
  ↓
检查任务和参数；检查模型/服务可用性
  ↓
创建工作目录与浏览器；创建持久 Python REPL（交互代码环境）
  ↓
模型读取任务、历史、工具返回和可选截图
  ↓
模型调用 python(code)，可在一个代码单元内做多步读取/操作
  ↓
REPL 执行 → 返回结果/错误/截图 → 进入下一轮模型请求
  ├─ 有新证据：保存 checkpoint（中间结果）
  ├─ 历史过长：压缩历史，保留可追溯档案
  ├─ 临近步数/时间上限：进入只允许交付的一轮
  └─ 模型交付：finish / finish_from_repl / 合法文本结果
  ↓
结果结构与交付内容检查 → 浏览器清理 → Judge（结果评审）
  ↓
返回 status、output、success、partial、usage、judgement
```

这是基于 Pydantic AI（Python 智能体框架）的循环，不是固定的“先规划 Agent，再执行 Agent，再反思 Agent”三个独立智能体。规划、尝试和修正主要发生在同一模型会话内。系统提示明确要求：用持久 Python 变量保存数据，浏览器通过 `browser-harness` 辅助函数和 CDP（Chrome 调试协议）操作；优先无障碍树发现元素，再进行操作或 DOM（页面结构）读取。

证据：[迁移说明中的引擎变化](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/MIGRATING.md)、[系统提示](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/prompt.py)、[任务初始化与执行](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/service.py#L452)。

### 2.2 状态、历史和记忆如何保存

- **本轮运行状态**：`Session` 保存 REPL、时间预算、最大步数、消息列表、是否进入交付阶段、部分结果、压缩检查点和统计信息。
- **短期工作记忆**：Python REPL 中的变量、导入和函数在普通调用间保留；模型不必把全部商品表反复写进文本。
- **可恢复的部分成果**：`checkpoint(filename, value, partial=True)` 保存并发布当前部分结果。最终超时或工作进程丢失时，可以返回 `partial`。普通草稿检查点不能自动等同于已发布的部分结果。
- **对话延续**：`add_new_task()` 让下一次 `run()` 延续同一对话。浏览器是否保留另受 `keep_alive` 控制；“会话历史存在”与“浏览器仍然存在”是两回事。
- **历史压缩**：在需要时把较早内容压缩成摘要，最近两组模型/工具消息继续保留，并把被覆盖消息和摘要写到工作目录。不能将摘要当作原始证据。

证据：[Session 字段](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/loop.py#L128)、[检查点约定](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/prompt.py)、[后续任务](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/service.py#L367)、[历史压缩源码](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/loop.py#L977)。

### 2.3 动作批次与错误恢复

一个模型请求可以生成一段 Python，代码中包含多个浏览器动作或批量提取。因此当前的“步”按模型请求计数，不等于一次点击。普通 Python/CDP 错误通常保留 REPL 状态；代码单元超时或工作进程退出会丢失 REPL 状态，但浏览器已发生的变化和磁盘文件仍可能存在。

系统提示明确提醒：失败调用可能已经部分执行，先检查现场，不自动重放不确定动作。这一点尤其适合购物场景；“点击加入购物车后超时”不能直接再点击一次。当前仓库还用互斥检查阻止同一 `Agent` 或同一 `Browser` 同时被两个任务驱动。

模型提供商临时错误有专门分类和预算控制，循环层通常只在 SDK 未经内置重试的情况下补一次临时请求重试；模型调用超时另走请求超时路径。不能笼统理解成“所有错误都重试一次”。自定义工具错误会以错误结果返回模型供其修正，并非必然终止整个任务。

证据：[失败后的状态约定](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/prompt.py)、[并发使用检查](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/service.py#L452)、[BrowserLoop 错误与重试分类](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/loop.py#L426)。

### 2.4 如何停止，以及完成后如何验收

`run()` 默认 `max_steps=100`、`timeout=1700` 秒。源码会在达到步数边界或接近时间边界时预留一次只交付结果的请求，拒绝继续执行普通函数工具；必要时还可能有一次交付修复请求。浏览器启动和结束清理时间不在这段循环超时内，所以它不是整个调用的绝对端到端时限。

`finish_from_repl()` 可以直接从已存在的变量交付结构化数据；输出模型负责结构验证。另有一次性检查，发现空占位结果或指向未写入文件的链接时，让模型修复交付，并要求不要重做浏览器动作。

这里至少有三个不同概念：

| 字段/结果 | 真实含义 | 购物助手不能如何误解 |
| --- | --- | --- |
| `status=completed` | 已交付某个结果 | 不能直接等于所有购物条件都满足 |
| `success` | 模型通过完成工具给出的自评，可能为空或为假 | 不能代替事实校验 |
| `judgement` | 运行后评审，检查任务、轨迹和可选截图 | 不能将 Judge 失败或缺失称为已验证 |

默认会做运行后 Judge；它使用任务模型及额外请求，评审结果包括成功、失败原因、注入迹象、验证码/阻拦迹象及经验提示。评审本身失败只记录警告，`judgement=None`，不会自动把已交付任务改为失败。因此业务层如果要求“验证通过才推荐”，需要额外定义门槛。

证据：[run 的步数语义](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/service.py#L452)、[交付阶段](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/loop.py#L426)、[交付检查与结构输出](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/loop.py#L253)、[结果字段](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/views.py#L84)、[Judge 运行](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/service.py#L632)。

### 2.5 登录和人工介入的真实边界

当前支持用专用本地用户资料目录保留登录，也支持 `Browser('chrome')` 连接已有 Chrome。`sensitive_data` 通过命名秘密输入，减少模型文本中暴露账号密码；源码和迁移文档同时说明，这并不是安全沙箱，模型生成的 Python、页面脚本、截图或云端录屏仍有各自的暴露边界。

**没有核实到当前版本提供可直接替代本项目 `needs_login_or_verification → resume_product_detail` 的通用人工暂停协议。** 旧 `pause()/resume()/stop()` 已移除；取消应使用异步任务取消，保留浏览器和继续对话是另外的能力。框架还带有云端验证码相关选项，但这不能被推导为本项目已能自动处理平台验证码。

本项目人工登录协议已经清楚，不应为了采用框架而退回隐式等待。建议继续由用户在现有窗口完成验证，原工具实例保留 `sessionId`，收到用户完成信号后再恢复；进程重启则明确失效。

证据：[迁移说明：浏览器、方法移除及秘密信任模型](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/MIGRATING.md)、[当前 Agent 参数及安全边界](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/browser_use/agent/service.py#L221)、[本项目会话约定](agent-data-sources.md#5-状态与浏览器会话)。

## 3. Stagehand：浏览器能力与外层 Agent 循环分开

### 3.1 当前 SDK 的三类能力

Stagehand 4.5.0 的 SDK 暴露 `act()`（执行自然语言操作）、`observe()`（观察可执行动作/定位器）、`extract()`（按结构提取数据）。SDK 客户端经 RPC（远程过程调用）与浏览器执行层协作。它也允许直接使用确定性的页面操作；不是所有步骤都必须调用模型。

`act()` 的实现为：捕获页面无障碍快照和元素映射 → 模型提出动作 → 执行确定性动作。如果模型标记 `twoStep`，再捕获变化后的页面并处理第二步。动作失败时，可以按配置执行一次重新观察并修复定位；超时会直接抛出。这里的 `success=true` 表示这次动作执行成功，不等于“已找齐用户想买的商品”。

`extract()` 从无障碍快照和可选视口截图开始，使用结构化模型输出及 Zod（数据结构校验库）处理结果。它保障返回形状，业务上的商品身份、规格一致性和价格语义仍需要应用验证。

证据：[当前 SDK](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/sdk-ts/src/stagehand.ts)、[act 流程](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/extension/services/actService.ts#L148)、[动作失败与定位修复](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/extension/services/actService.ts#L322)、[extract 流程](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/extension/services/extractService.ts#L94)。

### 3.2 官方外层 Agent 示例如何编排

官方 Vercel AI SDK 示例选择另一个更精简的浏览器工具面：

```text
外层 generateText（模型工具循环）
  ├─ snapshot：读取当前无障碍树，生成元素 ID
  ├─ run：执行 JavaScript，或使用上次快照 ID 做一批动作
  └─ screenshot：读取当前截图
        ↓
同一个持久 Stagehand 浏览器会话
        ↓
工具结果返回外层模型 → 决定继续或输出回答
```

该示例通过 MCP（模型上下文协议）连接同一工具合同，并用 `stopWhen: stepCountIs(20)` 限制外层循环。它展示的是一个宿主模型消费浏览器工具，不是三个并行浏览器智能体。README 还提供原生进程内工具作为替代：可以省掉 MCP 子进程和 JSON-RPC 中转，但需要针对宿主框架适配。

证据：[Vercel AI SDK 示例源码](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/integrations/vercel-ai/src/agent.ts)、[同一合同的两种接法](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/integrations/vercel-ai/README.md)、[Facade 工具合同](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/integrations/core/src/facade/contract.ts#L199)。

### 3.3 浏览器状态、批次和恢复

- **会话持久**：多个工具调用复用同一浏览器，而不是每次工具调用启动一个新浏览器。
- **工具串行**：Facade 用队列依次运行操作，避免一个工具导航时另一个工具读取旧页面。
- **快照有有效期**：元素 ID 来自最新快照；页面 URL 改变后拒绝复用原快照，并要求重新观察。没有已加载快照或 ID 过期会给出具体错误。
- **两种批次**：简单交互用 `actions`；提取、多步逻辑和等待用 `code`。传入时只能二选一。
- **有界执行**：Facade 批次当前配置 60 秒，页面采集期限 120 秒；连续 3 次采集期限错误会把会话标记为丢失，后续调用立即拒绝。参数反映该提交，不是对所有版本的承诺。
- **会话丢失有单独错误**：`StagehandFacadeSessionLostError` 不被当成普通空结果；会记录原因、工具和时间。

证据：[快照与动作](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/integrations/core/src/facade/tools.ts#L257)、[队列与丢失处理](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/integrations/core/src/facade/tools.ts#L553)、[期限常量与阈值](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/integrations/core/src/facade/tools.ts#L124)、[动作合同与失效说明](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/integrations/core/src/facade/contract.ts#L160)。

### 3.4 登录与验收

官方示例用 `localBrowser.launch({userDataDir})` 保留登录 Cookie（登录状态数据），先通过 `observe()` 找到输入框，再由确定性代码直接填写环境变量中的账号密码，减少把秘密交给模型的需要。这个示例是复用登录与秘密输入设计，并不能证明通用人工交接已经完成。

Stagehand 自带的评估体系有一个值得采用的分层：保留智能体自报成功，再由 verifier（验收器）给出评判，并记录验收失败/不确定状态。所读评估文档还规定，缺少回答、在已知工具匹配情况下完全没有浏览器调用，会拒绝“成功”；可选的数字来源匹配是文本启发式，不替代业务规则。这些是评估工具链的规则，不会自动应用到所有 SDK 调用。

证据：[登录示例](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/README.md)、[评估证据门槛与局限](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/evals/docs/verifier-gates.md)。

## 4. 对本购物助手的直接设计建议

以下是结合源码与当前仓库的设计建议，尚未实现，不应当成现有能力。

### 4.1 复用什么，不必照搬什么

| 借鉴点 | 本项目落地方式 | 原因 |
| --- | --- | --- |
| 单宿主循环消费工具 | 一个推荐 Agent 调用现有五个 MCP 工具，或直接调用 `ShoppingAgentTools` | 当前已有商品身份、价格、缺失字段和登录状态合同 |
| 显式本轮状态 | 保存需求、候选商品、已取详情、待人工会话、预算、证据索引 | 避免模型只靠聊天文本记住采了哪件商品 |
| 小批量、及时保存 | 每取得一件详情即写任务检查点，再取下一件 | 一次失败仍能交付已有资料 |
| 平台串行 | 同平台详情逐个等待；人工等待也继续占用平台任务 | 当前工具已经存在该约束，不能用并行采集破坏它 |
| 完成与成功分离 | 分别记 `executionStatus`、`requirementCoverage`、`verificationStatus` | “工具调用结束”不能证明比较可信 |
| 有限修正 | 参数校验、平台限制、登录和临时渲染分别处理 | 不能把所有错误交给模型无限刷新重试 |
| 结果独立验收 | 对来源、采集时间、商品身份、价格类型、未知字段和硬性条件做程序检查 | 比单次模型自评更可复现 |

当前约束证据：[现有接口和状态说明](agent-data-sources.md)、[`src/agent-tools.mjs`](../src/agent-tools.mjs)、[`src/sources.mjs`](../src/sources.mjs)。

### 4.2 推荐的运行状态

```text
understanding（理解需求）
  → needs_clarification（必要信息待补）
  → planning（选择查询和核实条件）
  → searching（调用现有搜索）
  → collecting（逐件取详情并存证据）
      → waiting_for_user（登录/验证/错页纠正）
          → collecting（用户完成后恢复原任务）
      → source_blocked（来源受限，记录原因并收尾）
  → comparing（先验证硬性条件，再排序）
  → verifying（检查结论是否有证据）
  → delivered / delivered_partial / failed / cancelled
```

这些是上层任务状态，不替换工具层现有的 `ok/partial/needs_login_or_verification/...`。工具的 `partial` 是资料不完整但仍有有效数据；上层是否还能给出推荐，要看缺失项是否涉及用户的硬性条件。

### 4.3 一条可验收的最小链路

1. **接收需求**：解析品类、预算、用途、必须条件、偏好。缺预算等关键项时才追问；不影响查询的信息可先带假设执行。
2. **查看能力**：调用 `list_sources`，记录本轮实际可用来源；本项目默认是苏宁搜索，Apple 仅为已验证模板的官方规格参考。
3. **搜索候选**：调用 `search_products`，保存列表卡片及 URL（网址）；不能把列表页当作完整详情。
4. **逐件详情**：先取 3 件候选，串行执行，保存每件原始数据、采集时间和工具状态。这里的 3 件是初始产品策略建议，不是框架要求。
5. **处理人工状态**：原样保存真实 `sessionId` 和 `targetUrl`；向用户说明需要的网页操作；待用户完成后在原实例恢复。取消则关闭会话。
6. **标准化比较**：保留 `exact/starting_at/range/unknown`，不将未知当成零，不将不同店铺或配置合并；缺乏证据的硬性条件标为待确认。
7. **生成推荐**：给出首选、备选、适合原因、不足和证据链接；只有用户条件与证据支持的理由才能进入推荐。
8. **验收交付**：程序检查每个事实有来源、每个价格有种类与时间、每个硬性条件有满足/不满足/未知判定。若证据不足，交付部分结果及下一步，而不是伪造完整比较。
9. **释放资源**：释放不再需要的浏览器会话；保存任务回执、未完成原因和本轮使用的来源能力。

### 4.4 必须提前约定的停止规则

建议给本项目明确配置候选上限、模型调用上限、总时间预算和结果整理预留时间，具体数值通过试跑确定，不照搬框架默认值。满足下列任一条件就进入收尾：

- 达到约定的可比较候选数量，且每件已核查用户的硬性条件。
- 来源明确阻拦、浏览器任务失效或用户取消。
- 达到步数或时间预算，已有记录作为部分结果交付。
- 现有可用来源无法验证关键条件，明确写“无法确认”，必要时交由用户选择补充方式。

## 5. 交付与验证范围

本专题交付了两个真实 GitHub 仓库在固定提交下的流程、关键源码入口、可复用机制和适用边界。远程事实来自源码阅读；没有执行框架运行时测试，没有验证其成功率或延迟，没有复测任何电商数据来源。本项目当前能力继续以 `src/sources.mjs`、运行时 `list_sources` 和既有接手报告为准。

补充读取的测试证据包括 browser-use 的浏览器结束后重启、`keep_alive` 保留 REPL、结构化输出、未完成时无最终结果等测试，以及 Stagehand 对会话丢失遥测的初始化/浏览器启动时间计入测试。这证明仓库包含相应检查，不代表本次执行过它们：[browser-use 测试](https://github.com/browser-use/browser-use/blob/456ff150afb8fd09fc32db1a0d4d64bd85c505cd/tests/ci/test_agent.py#L25)、[Stagehand 会话丢失测试](https://github.com/browserbase/stagehand/blob/2290e72aeecea208ca9fe11c941c74b4480326f4/packages/integrations/core/tests/facade-stdio-session-age.test.ts)。

推荐后续实现先完成“现有商品工具 + 一个显式状态的推荐 Agent + 独立结果校验”，用离线样例覆盖成功、缺字段、价格类型和参数冲突，再用一个授权的真实搜索任务验证登录恢复与资源清理。是否引入 browser-use 或 Stagehand 应由新增浏览器需求决定，而不是先替换已经验证的商品采集层。
