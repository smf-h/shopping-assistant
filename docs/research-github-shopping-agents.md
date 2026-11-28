# GitHub 购物与研究型 Agent 源码调研

调研日期：2026-11-28。调研方式：读取 GitHub API（应用程序接口）返回的仓库提交及文件树，并读取固定提交的原始源码；没有部署这些外部项目，没有登录电商，没有执行下单。本文的“已核实”只表示源码中存在该行为，不表示已经在本地运行成功。

本项目背景以 [商品数据接手报告](agent-data-sources.md) 为准：已经有苏宁搜索、逐件详情、人工登录恢复及 MCP（模型上下文协议）工具，尚缺大模型推荐编排与用户界面。因此本次重点研究“怎样把真实数据工具编排成可交付的购物助手”。

## 1. 调研结论

最值得借鉴的是三个相互补充的设计：

1. **AWS 官方购物助手：模型从受控目录选商品编号，程序据此读取商品事实。** 搜索、推荐、对比、库存和订单分为不同任务；推荐必须来自检索结果，最终商品卡片由产品服务补齐。这很适合本项目已有的“搜索卡片→逐件详情”接口。[A1][A2][A3]
2. **OpenAI 官方研究示例：先生成结构化计划，再执行搜索，最后统一写报告。** 实现短小，适合学习职责分离，但它没有完整的主动澄清、证据校验与质量不合格后补搜循环，不能直接称为生产级购物决策系统。[O1][O2][O3]
3. **LangChain Open Deep Research：需求澄清→研究简报→主管调度→子研究员有界循环→压缩证据→报告。** 对本项目有价值的是显式状态、可配置的停止条件、原始证据留存和评估方式；不必一开始复制其全部多智能体结构。[L1][L2][L3][L4]

由以上源码推导出的本项目建议是：**先做一个购物编排器，把澄清、搜集、规则筛选、证据检查和表达拆成步骤。模型负责理解和解释，程序负责事实、金额、硬约束和状态。** 这是本次设计建议，不是三个仓库共同声明的标准。

## 2. 固定版本与选取原因

| 项目 | 固定提交 | 角色与可借鉴点 | 不能据此宣称的能力 |
| --- | --- | --- | --- |
| [AWS 购物助手](https://github.com/aws-solutions-library-samples/guidance-for-generative-ai-shopping-assistant-using-agents-for-amazon-bedrock) | `390bc7ade16965ed3c0ca2b91c839663b3e70372`，提交时间 2026-11-13 UTC | 官方完整购物演示；目录检索、商品展示、比较、会话、动作接口 | 任意中国电商实时比价、实际付款、真实订单落库、真实邮件发送 |
| [OpenAI Agents Python](https://github.com/openai/openai-agents-python) 的 `examples/research_bot` | `6afdd47b4fab14d61e0e6f7c002e6ec9b36fcd71`，提交时间 2026-11-25 UTC | 官方三阶段研究示例，仓库含商品推荐报告样例 | 购物专用事实库、当前库存、SKU（规格商品）一致性校验、质量闭环 |
| [LangChain Open Deep Research](https://github.com/langchain-ai/open_deep_research) | `1b7d2e80db9faa586165c60e09096dbbfd483a64`，提交时间 2026-08-10 UTC | 完整研究图、有界子任务、来源与报告评估 | 电商适配器、现价保证、真实平台登录和购买 |

选择这些项目是因为能够追到执行源码，不按星标数认定可靠性。Google ADK 样例库也做过路径检查，但没有把未找到的“shopping-agent”名称当作已经存在的参考。

## 3. AWS：从购物意图到产品事实，再到动作

### 3.1 核实到的实际流程

```text
用户文字 / 图片 + 可选用户资料
  → UI 保持 session_id（会话编号），调用 Bedrock Agent
  → Agent 根据购物指令选择任务
      ├─ 关键词搜索：目录检索，提示词限定最多 3 次
      ├─ 购物意图：抽取品类/风格等，检索目录，推荐组合与替代项
      ├─ 加入订单：库存查询，形成商品与数量，补搜互补商品
      └─ 结算：补齐客户信息，提示要求先确认订单，再调用订单工具
  → 模型返回商品编号/数量及可选对比结构
  → UI 用 productId 调产品服务，读取名称/图片/价格
  → 展示商品卡片、详情或对比；保存会话消息与 trace（调用轨迹）
```

证据：任务分类及三次检索限制在购物指令中；知识库、库存/订单动作组和用户补充信息动作在基础设施代码中；前端解析 `<products>` 的商品编号后调用 `get_product_details(product_id)`，而不是直接把模型输出当作完整商品事实。[A1][A2][A3]

### 3.2 工具和状态怎样分工

| 部分 | 源码中的职责 | 本项目可以怎样用 |
| --- | --- | --- |
| 商品知识库 | 提供自有公司目录，Agent 指令要求只推荐目录检索到的商品 | 把本次 `search_products` 返回结果作为允许推荐的候选集合 |
| 商品服务 | 依据商品编号返回详情，前端据此展示真实字段 | 模型选择候选链接，程序逐件调用 `get_product_detail`；名称/价格从详情读取 |
| 动作组 | OpenAPI（接口规范）定义库存、创建订单、发送确认邮件 | 第一版不接交易；保留未来单独接入动作的边界 |
| 用户输入动作 | `AMAZON.UserInput` 允许请求完成任务所需的缺失信息 | 只在预算/关键兼容性等会改变结果时追问，保存已确认条件 |
| 会话状态 | UI 保存消息、购物车、选中商品；注入时间与可选用户资料 | 保存偏好和本次任务；浏览器恢复编号另外保存，避免与长期偏好混用 |
| 调用轨迹 | `enableTrace=True`，收集编排事件；前端展示模型用量和成本 | 记录工具名、参数、状态、耗时、错误和证据编号，用于回放与定位问题 |

上述事实分别见基础设施动作定义、UI 会话初始化及 Bedrock 调用封装。[A2][A3][A4]

### 3.3 必须识别的演示边界

**订单并没有完成真实交易。** `create_order` 的源码写着“Implement order creation logic here”，实际只是读取请求字段、生成随机 UUID（唯一编号）、用请求价格乘数量求和，然后返回订单对象；没有看到支付、持久化订单或真实履约调用。`send_order_confirmation_email` 校验字段后只返回成功字符串，没有实际邮件发送。[A5]

因此，这个项目可以证明“购物动作怎样被拆分与调用”，不能证明“装好就能真实下单”。而且它的总额取自请求中的 `price`，如果开发真实交易系统，应由受信任的服务重新查价和计算。这是从源码风险推导出的改造建议。[A5]

**三次检索与确认订单主要是提示词约束。** 本次查看到这些规则写在购物指令中，不能据此认定已经由应用代码硬性执行。对本项目而言，搜索次数、访问预算和是否允许动作应放进编排代码，不能只寄希望于模型听话。[A1]

**前端的 XML（标记格式）加 CSV（表格文本）解析可以理解，但不适合直接照搬。** 该演示用正则提取 `<products>`、Pandas 读取 CSV。建议本项目复用现有 JSON（结构化数据）和输入校验，给模型输出设置明确结构，避免价格和字段在文本转换中失真。[A3]

### 3.4 本项目的直接迁移点

1. 把“允许推荐的商品”限制为本次拿到详情的候选编号与链接。
2. 将购物意图、比较、追问等语义任务交给模型；金额、字段缺失、预算判定、来源时间交给程序。
3. 商品卡片使用真实详情渲染；模型只生成引用商品编号的推荐理由。
4. 先交付搜索与推荐；如果未来加入交易，再设计可靠的库存、重新查价、用户确认和动作服务。

以上为本项目建议；AWS 示例本身使用自有目录，并不解决苏宁网页解析和本项目已有的平台限制。

## 4. OpenAI：最容易理解的三阶段研究流程

### 4.1 已核实的控制流

```text
用户输入研究问题
  → PlannerAgent：输出 WebSearchPlan
       searches[] = {query: 搜索词, reason: 搜索目的}
  → ResearchManager：为搜索计划的每项创建 SearchAgent 任务
  → SearchAgent：使用 WebSearchTool（网页搜索工具），输出简短摘要
  → 汇总成功摘要
  → WriterAgent：输出 ReportData
       {short_summary, markdown_report, follow_up_questions}
  → 显示摘要、完整报告和后续问题
```

计划和报告使用 Pydantic（结构校验库）模型；管理器的实际执行顺序就是计划→搜索→报告。每条搜索都独立创建任务并按完成顺序收集结果，调用过程有统一 trace。[O1][O2][O3][O5]

仓库包含冲浪板选购的 `product_recs.md` 输出样例，说明该研究流程能用于商品研究和购买建议，但样例报告不是可实时验证的商品数据库。[O4]

### 4.2 优点与缺口

| 已实现 | 对本项目的意义 |
| --- | --- |
| 先结构化列出搜索词与原因 | 先明确为什么搜、搜什么，便于展示进度和控制预算 |
| 搜索摘要交给统一写作角色 | 避免每个搜索角色都自由输出最终推荐，便于统一表达 |
| 独立的搜索与写作接口 | 可以先用离线样例验证推荐与界面，再接实时浏览器工具 |

| 已核实的缺口 | 不能直接复制的原因 |
| --- | --- |
| Planner 提示输出 5–20 个搜索词，但字段只是列表，没有在该模型里编码最少/最多项约束 | 搜索上限应由应用配置及校验器硬性限制，提示词数字本身不是配额控制 |
| 搜索采用并行任务 | 本项目同平台浏览器必须顺序执行；只有不争用同一会话的独立任务才可以并行 |
| `_search` 捕获全部异常，返回 `None` | 会丢失错误类型与原因；与本项目快速失败要求不符，应保留具体工具错误 |
| 搜索结束后直接写报告，没有检查证据覆盖是否足够的节点 | 不应在全部搜索失败或关键参数未知时仍生成像已证实的推荐 |
| 搜索摘要和报告没有商品级统一证据结构 | 本项目仍需要商品链接、字段来源、采集时间、价格类型和缺失项 |

前四项可以直接从管理器和 Agent 定义核实；README 也把进一步规划和质量评估后补搜列为“Suggested improvements（改进建议）”，不是已经实现的能力。[O1][O2][O3]

### 4.3 借鉴后的购物版流程

建议保留其职责划分，但改成：

```text
结构化需求与有限搜索计划
  → 现有工具顺序搜集同平台候选详情
  → 程序硬约束筛选及证据检查
  → 关键事实不足：有限补搜或向用户说明未知
  → 模型按已验证候选与证据写推荐
  → 程序校验引用与金额，再交付
```

这比直接把所有搜索摘要送进写作模型更适合需要区分“商家宣称”“参数冲突”“未取得评论正文”的购物场景。

## 5. LangChain：可控的主管与研究员循环

### 5.1 实际流程和显式状态

```text
messages（用户消息）
  → clarify_with_user：判断是否需要澄清
       ├─ 需要：输出问题，本轮结束，等待用户新输入
       └─ 不需要：write_research_brief 生成研究简报
  → research_supervisor（主管子图）
       ├─ ConductResearch：委派一个或多个独立研究主题
       ├─ think_tool：记录策略检查
       └─ ResearchComplete / 无工具调用 / 达到上限：结束研究
  → researcher（研究员子图）
       → 搜索或 MCP 工具 → 检查结果 → 必要时继续
       → 完成或达到工具轮数 → compress_research 压缩证据
  → 主管汇总 notes（摘要）和 raw_notes（原始笔记）
  → final_report_generation：依据简报与摘要写最终报告
```

入口澄清、研究简报、主管子图和报告节点都能在图定义中追到；澄清分支使用 `Command(goto=END)`，这是本轮返回问题，并不是源码已实现任意浏览器会话自动恢复。[L1][L2][L8]

状态定义中分别保存 `research_brief`、`supervisor_messages`、`research_iterations`、`research_topic`、`tool_call_iterations`、`compressed_research`、`raw_notes` 等字段，避免仅依赖一长串聊天文本维持任务。[L3]

### 5.2 停止条件是真实代码的一部分

| 层级 | 已核实条件与默认配置 | 可以借鉴的设计 |
| --- | --- | --- |
| 澄清 | `allow_clarification=True`；需要澄清则输出问题并结束本轮 | 追问是状态分支，回答后接着原需求处理 |
| 主管 | `ResearchComplete`、无工具调用，或 `research_iterations > max_researcher_iterations`；配置默认 6 | 主动完成和强制预算上限分别保存，不能把耗尽预算当成研究充分 |
| 子研究员 | 无调用，或完成标记，或 `tool_call_iterations >= max_react_tool_calls`；配置默认 10 | 一个商品/主题的搜集也需要上限与停止原因 |
| 并发研究 | 默认 `max_concurrent_research_units=5`；超出部分返回限制消息 | 每种资源单独限制；本项目苏宁浏览器仍应为 1 |
| 结构输出 | `max_structured_output_retries=3` | 只针对可恢复的结构错误有限重试，不能无限重写 |

注意主管源码使用 `>`，不能把默认配置 6 简化成“代码保证恰好最多执行 6 次模型调用”。这些数值是参考项目的配置，不建议直接拿来作为本项目购物任务默认值。[L2][L4][L8]

### 5.3 证据与评估怎样做

报告提示明确要求来源编号及来源列表；这是写作要求，不等于应用已经对每条来源进行了独立真实性验证。[L5]

`tests/evaluators.py` 提供相关性、结构、正确性、完整性、总体质量和 Groundedness（结论是否有上下文依据）评估；其中 Groundedness 评估把最终报告与 `raw_notes` 比较，逐条提取断言并判断有无依据。评估脚本通过 LangSmith（运行记录与评估平台）调用这些评估器，还给图配置了 `MemorySaver`（内存检查点）。这是评估运行配置，不能据此称该仓库已经默认支持持久化任务恢复。[L6][L7]

购物任务需要补充程序能确定的指标：是否超预算、推荐商品是否存在、URL 是否匹配、价格类型是否被误读、关键兼容性是否未知。模型裁判可以评价解释的有用性，不能代替这些规则检查。此为本项目适配建议。

### 5.4 源码中仍需谨慎的地方

主管执行研究任务时有一个 `except` 分支，其条件含 `or True`，因此任意被该分支捕获的异常都会结束研究阶段并沿用已有笔记，不只针对 Token（模型文本单位）超限。若直接照搬，可能把故障变成不完整报告而弱化错误可见性；本项目应保留具体错误并明确标记“部分完成”。[L2]

研究循环、状态图和报告评估值得借鉴，但成熟仓库的每一行实现都需要结合本项目的快速失败规则判断，不能因为它是官方项目就照搬异常处理。

## 6. 三个项目对本项目的具体启发

### 6.1 模型与程序的分工

| 工作 | 首选承担方 | 原因 |
| --- | --- | --- |
| 识别“办公、便携、预算 100 元”等意图，判断关键追问 | 模型，输出受校验结构 | 自然语言含歧义，适合语义理解 |
| 可用来源、URL 白名单、同平台串行、任务状态 | 程序和现有工具 | 必须稳定遵守，不能依赖模型自觉 |
| 商品真实价格、参数、来源、采集时间 | 已采集详情 | 避免模型补全未知事实 |
| 金额运算、硬预算、连接方式等明确约束 | 程序规则 | 可重复，可逐条解释 |
| 偏好排序、取舍解释 | 模型结合程序筛选结果 | 需要理解使用场景，但解释必须引用证据 |
| 报告引用、候选存在性、未知值表达 | 程序校验 | 阻止不存在的商品或伪精确结论流入界面 |
| 推荐文案是否易懂、有帮助 | 人工样例评审，可补充模型评估 | 不是只靠字符串匹配能够判断 |

这是综合建议，不是声称任意参考仓库完整实现了这一整张表。

### 6.2 建议的最小落地闭环

1. 接受用户需求，产出品类、预算、用途、必须条件、偏好和待确认项。
2. 必要时只追问影响选择的关键问题；否则记录假设并继续。
3. `list_sources` 确认本次能力，按当前真实来源生成有限搜索计划。
4. `search_products` 得到候选列表，保留真实 URL（网址）；先选 3 件逐个展开详情。
5. 每件 `get_product_detail` 按状态处理；人工登录保持原进程和 `sessionId`，用户完成后恢复。
6. 保存原始详情及结构化证据；保留价格类型、时间、缺失项、商家参数冲突。
7. 由规则把候选分为“满足”“不满足”“关键条件未知”；不要把未知自动判为满足。
8. 证据不足时只允许有限补搜；来源受限、预算耗尽时说明原因并交付已取得结果。
9. 模型生成“首选、备选、为何推荐、何时不适合”，引用已取得证据。
10. 程序校验所有推荐商品、金额与引用，再展示对比和来源；用户追加偏好时复用已取得的事实，必要时再查新价。

同一平台的详情不可复制 OpenAI 示例的并行搜索方式。历史 JSON（数据文件）只用于离线验证；以实际 `collectedAt` 标识时间，不能用文档生成时间冒充最新价格。

### 6.3 交付时应附的验收证据

- 一条正常购物需求的完整回放：需求对象→搜索计划→工具响应→候选筛选→最终推荐。
- 一条缺失关键字段的回放：系统承认未知，并说明它如何影响选择。
- 一条参数冲突的回放：保留双方原文及来源，避免替商家纠正数据。
- 一条登录中断与恢复的回放：同一工具进程、同一 `sessionId`，取消后释放浏览器。
- 一条平台限制回放：`blocked`（被限制）与工具异常均保留具体原因，不包装为成功。
- 一条预算或兼容性硬约束回放：能明确解释为什么淘汰某件候选。
- 一条历史样例展示：45/79/69 元明确标为历史展示价，评论正文未取得，不能生成“差评集中在某点”的假结论。

这些是本项目建议的验收材料；本次仅完成调研与流程设计，没有实现、部署或跑通新的推荐 Agent。

## 7. 源码证据索引

以下链接均指向本次实际读取的固定提交。

[A1]: https://github.com/aws-solutions-library-samples/guidance-for-generative-ai-shopping-assistant-using-agents-for-amazon-bedrock/blob/390bc7ade16965ed3c0ca2b91c839663b3e70372/deployment/bedrock_agent/shopping_agent/shopping_agent_instructions.txt
[A2]: https://github.com/aws-solutions-library-samples/guidance-for-generative-ai-shopping-assistant-using-agents-for-amazon-bedrock/blob/390bc7ade16965ed3c0ca2b91c839663b3e70372/deployment/lib/bedrock_shopping_agent_stack.py#L115-L178
[A3]: https://github.com/aws-solutions-library-samples/guidance-for-generative-ai-shopping-assistant-using-agents-for-amazon-bedrock/blob/390bc7ade16965ed3c0ca2b91c839663b3e70372/source/retail_ai_assistant_app/pages/1_Shopping_Agent.py#L33-L203
[A4]: https://github.com/aws-solutions-library-samples/guidance-for-generative-ai-shopping-assistant-using-agents-for-amazon-bedrock/blob/390bc7ade16965ed3c0ca2b91c839663b3e70372/source/retail_ai_assistant_app/utils/bedrock.py#L66-L116
[A5]: https://github.com/aws-solutions-library-samples/guidance-for-generative-ai-shopping-assistant-using-agents-for-amazon-bedrock/blob/390bc7ade16965ed3c0ca2b91c839663b3e70372/deployment/bedrock_agent/shopping_agent/action_groups/create_order_actions/lambda/index.py#L114-L181
[O1]: https://github.com/openai/openai-agents-python/blob/6afdd47b4fab14d61e0e6f7c002e6ec9b36fcd71/examples/research_bot/manager.py
[O2]: https://github.com/openai/openai-agents-python/blob/6afdd47b4fab14d61e0e6f7c002e6ec9b36fcd71/examples/research_bot/agents/planner_agent.py
[O3]: https://github.com/openai/openai-agents-python/blob/6afdd47b4fab14d61e0e6f7c002e6ec9b36fcd71/examples/research_bot/README.md
[O4]: https://github.com/openai/openai-agents-python/blob/6afdd47b4fab14d61e0e6f7c002e6ec9b36fcd71/examples/research_bot/sample_outputs/product_recs.md
[O5]: https://github.com/openai/openai-agents-python/blob/6afdd47b4fab14d61e0e6f7c002e6ec9b36fcd71/examples/research_bot/agents/writer_agent.py
[L1]: https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/src/open_deep_research/deep_researcher.py#L60-L176
[L2]: https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/src/open_deep_research/deep_researcher.py#L225-L347
[L3]: https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/src/open_deep_research/state.py
[L4]: https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/src/open_deep_research/configuration.py#L38-L118
[L5]: https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/src/open_deep_research/prompts.py#L284-L307
[L6]: https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/tests/evaluators.py
[L7]: https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/tests/run_evaluate.py
[L8]: https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/src/open_deep_research/deep_researcher.py#L435-L719

- [A1：AWS 购物任务指令][A1]
- [A2：AWS 知识库、动作组及缺失信息动作][A2]
- [A3：AWS 会话与商品编号补全展示][A3]
- [A4：AWS 运行时调用与轨迹收集][A4]
- [A5：AWS 库存、订单和邮件动作实现][A5]
- [O1：OpenAI 研究管理器][O1]
- [O2：OpenAI 搜索计划结构][O2]
- [O3：OpenAI 已实现流程与改进建议][O3]
- [O4：OpenAI 冲浪板商品推荐样例][O4]
- [O5：OpenAI 结构化报告定义][O5]
- [L1：LangChain 澄清与研究简报][L1]
- [L2：LangChain 主管停止条件和异常处理][L2]
- [L3：LangChain 状态模型][L3]
- [L4：LangChain 并发、轮数和重试配置][L4]
- [L5：LangChain 报告来源要求][L5]
- [L6：LangChain 评估器][L6]
- [L7：LangChain 评估运行及内存检查点配置][L7]
- [L8：LangChain 研究员循环、压缩、报告和主图][L8]
