# 购物助手：搜索预算、粗选与详情读取设计

更新：2026-12-03。范围：网页版选购会话（`src/web-session.mjs`）与 MCP 工具层（`src/mcp-server.mjs`）。本文把**已实现**和**设计建议**分开标注：已实现的给文件行号，设计建议标注「未实现」，避免把方案当成现状。**2026-12-03 晚更新：按[实施方案](shopping-agent-search-implementation-plan.md)完成第 2–6 节代码改动，状态列与第 6 节已改为实现对照；耗时和 p 值仍需在线测量。**

## 0. 一页结论

| 决策 | 取值 | 状态 |
| --- | --- | --- |
| 单次搜索返回 | 30 张（工具上限 30；同一页请求，12 与 30 的耗时差 1–3 秒） | 已实现（网页显式传 `limit: 30`，MCP 默认值 6 不变） |
| 搜索轮次 | 常规 2 词 × 2 页 = 120 张（4 次列表）；充分模式 3 词 × 4 页 = 360 张（12 次列表） | 已实现（`src/search-budget.mjs`） |
| 详情总量 | 常规上限 6 件，充分/高客单 12 件；按 3 件一批，达标即停 | 已实现（`src/search-budget.mjs`、`src/web-session.mjs`） |
| 停止条件 | 合格 ≥ 2–3 件且差异可解释，或连续两批新增合格为 0，或额度/时限耗尽 | 已实现（`src/web-session.mjs`） |
| 分工 | 模型做语义排序与追问措辞；程序做分桶、配额、去重、早停、校验 | 已实现 |
| 时延目标 | 30 秒（低客单）到 2 分钟（高客单） | 设计目标（待在线测量回填） |

核心判断：**搜索预算不是三个同样的数字，而是查询数、卡片数、详情数三个成本不同的预算**。查询和卡片便宜，详情贵且串行，三者要分开定。

## 1. 同类产品怎么做的

只列能追到源码或官方文档的部分，项目与固定提交见第 7 节。

| 项目 | 工具面 | 预算 | 详情策略 |
| --- | --- | --- | --- |
| Anthropic commerce-agents | `search_products(query,filters,limit)` 返回 id/标题/品牌/价格/评分/可售；`get_product_details(product_id)` 返回描述、参数、评论亮点、逐规格价格与库存 | `limit` 由 `max_search_results` 截断；参考实现把 `web_search` 的 `max_uses` 固定为 3 | 默认先搜；一次搜索对应一个独立目标，同轮发完；展示 3–6 件；`present_comparison` 只比 2–4 个入围款 |
| NVIDIA retail assistant | `search_catalog_tool(scopes[])` 每个 scope 带语义查询、类目、硬约束、`scope_complete`；返回 `PRODUCT_REF` + 名称/类目/价格/图片；`get_product_details_tool(product_ref)` | 每轮 10 次目录搜索、单次 36 件、每轮 10 次详情、90 秒执行预算、图步数 48 | 同一归一化 scope 每轮只跑一次，换措辞重发返回 `STOP_TOOL_USE`；详情读满同样返回 `STOP_TOOL_USE` |
| 中文轻量实现（frieren-123） | `search(keyword,max_pages,platform)`；`filter_products(requirements,top_n)` 把最多 100 条摘要给模型、模型只回 ID | 每来源默认 1 页，可设 1–20 页；初筛默认 3 件 | 规则排序 → 模型初筛 → 只对入围商品单独开详情 |
| 研究型：LangChain / dzhng / Perplexity | 搜索 + 抓正文两段式 | LangChain：主管 6 轮、研究员 10 次工具、5 并发；dzhng：breadth 4、depth 2、每查取 5 条、下层宽度 `ceil(breadth/2)`；Perplexity：「dozens of searches」，3 分钟内 | 澄清是图上一个节点；主管反复「反思→补搜」，到 `ResearchComplete` 或上限为止 |

三条共性：

1. 检索和详情永远是两个成本数量级的工具，不合并；
2. 上限写在代码或配置里，提示词只负责「什么时候用」；
3. 展示是工具调用（模型只回商品引用），价格和图片由服务端回填，模型无法编造。

## 2. 工具集

### 2.1 已实现的九个

来源：`src/mcp-server.mjs` 的 `registerTool`。契约见 `src/contracts.mjs`、`src/extended-contracts.mjs`、`src/presentations.mjs`。

| 工具 | 参数 | 产出 | 调用时机 |
| --- | --- | --- | --- |
| `list_sources` | `{}` | 各来源的 `search/detail` 能力与限制 | 每轮开始一次 |
| `search_products` | `query, page=1, limit=6, sort, minPrice, maxPrice, excludeProductUrls[], cacheMode` | 卡片 `sku/title/price/priceText/priceStatus/productUrl/shopName/imageUrl/commentText` + `pagination/deduplication/warnings` | 需要一批候选时 |
| `get_product_detail` | `url, cacheMode, timeoutMs` | 参数、选项、价格语义、`missingFields`、`qualityIssues` | 卡片不足以支撑结论时 |
| `get_product_variants` | `url, limit=10` | 逐规格价格与可售状态、地区、覆盖范围 | 规格或库存改变结论时 |
| `get_product_reviews` | `url, page=1, limit=20, scope` | 评论正文、范围、样本数 | 只对 1–2 个入围款 |
| `present_products` | `title, layout, picks:[{productId, reason}]` | 服务端按引用回填的卡片 | 选定要展示的商品后 |
| `present_comparison` | `entries:[{productId, pros, cons, bestFor}], dimensions` | 2–4 个入围款的对比表 | 需要比较差异时 |
| `resume_product_detail` | `sessionId` | 续跑原任务 | 人工登录/验证后 |
| `close_browser_session` | `sessionId` | 关闭待操作任务 | 用户取消时 |

参数约束（已在代码中强制）：`page` 1–100，`limit` 1–30，`sort` 三值，`cacheMode` 默认 `prefer_cache`，`timeoutMs` 1000–120000，排除列表最多 300 条（`src/contracts.mjs:29-43`）。展示工具只接受本次工具会话已取得的完整商品链接或唯一商品编号，同编号多店报价必须用链接区分（`src/product-registry.mjs`）。

### 2.2 已实现的展示工具与内部步骤

| 工具/步骤 | 形态 | 作用 |
| --- | --- | --- |
| `present_products` | 工具，`{title, layout, picks:[{productId, reason}]}` | 卡片由服务端按 ID 回填，模型只给引用和一句理由，避免复述价格 |
| `present_comparison` | 工具，`{entries:[{productId, pros, cons, bestFor}], dimensions}` | 2–4 个入围款的对比视图，维度值由服务端从规格回填 |
| `triage` | **内部步骤，不是对外工具** | 读详情之前调一次模型，给候选排序并生成每件的待验证问题 |

`triage` 不注册成工具的原因：它不访问外部世界，只是把「粗选排序」这一步交给模型；做成工具会让模型有机会反复调用，反而多出往返。网页会话里由 `ShoppingWebSession.triageStep` 调用一次。

### 2.3 工具描述要写「时机 + 禁止事项」

可抄的原文：

- NVIDIA：`Use it before asserting any attribute that search did not return.`
- Anthropic：`Use for a question about one product, before comparing finalists or choosing a variant.`
- NVIDIA：`A zero-result search proves absence only for its own exact scope.`

对应到本项目，`search_products` 的英文描述建议为：`Search the catalog; returns candidates with title, price and shop. Results are candidates, not verified facts: open a detail before asserting any attribute this result does not carry.`

## 3. 搜索预算：三个数分开算

### 3.1 三个预算

| 预算 | 成本 | 建议值 | 上限 | 决定什么 |
| --- | --- | --- | --- | --- |
| 查询数 | 4–8 秒/次 | 4 次（2 词 × 2 页） | 12 次（充分模式） | 覆盖哪些子分布 |
| 卡片数 | 约 0.2 秒/张（同一页） | 120 张（去重后） | 360 张（充分模式） | 粗选池有多大 |
| 详情数 | 2–5 秒/件，串行 | 3–6 件 | 12 件（充分/高客单） | 结论有多强 |

关键点：`limit` 从 12 提到 30 只多等 1–3 秒（多等懒加载价格），信息量 2.5 倍，所以**卡片预算没有理由保守**；详情是逐件串行的，**不该跟着卡片一起放大**。

实现位置：三档预算、每页返回数、详情批大小和时限都在 `src/search-budget.mjs`；网页层按 `minPrice/maxPrice` 与硬条件数量选档，`SHOPPING_SEARCH_BUDGET` 可显式指定 `low/regular/ample`，`SHOPPING_SEARCH_DEADLINE_MS` 可覆盖时限。

### 3.2 延迟账

| 配置 | 搜索 | 详情 | 合计 |
| --- | --- | --- | --- |
| 当前（2 次 × 6 张 + 3 件详情） | 8–16 秒 | 6–15 秒 | 15–30 秒 |
| 常规（4 次 × 30 张 + 6 件详情） | 16–32 秒 | 12–30 秒 | 30–60 秒 |
| 充分（12 次 × 30 张 + 6 件详情） | 48–96 秒 | 12–30 秒 | 1–2 分钟 |
| 高客单（12 次 × 30 张 + 12 件详情） | 48–96 秒 | 24–60 秒 | 1.5–2.5 分钟 |

NVIDIA 的配置注释给过同口径的实测：*「Every tool call costs a full model round trip (~8s measured; the tool itself is ~1s)」*，所以它把 90 秒预算压到 7 次工具调用。浏览器方案里单次工具更快，但多了页面加载和懒加载。

### 3.3 按决策成本分档

| 场景 | 查询 | 卡片 | 详情 | 评论 | 时延 |
| --- | --- | --- | --- | --- | --- |
| 鼠标、数据线（<100 元） | 2 | 60 | 3 | 0 | 30 秒 |
| 小家电、鞋服（100–500） | 4 | 120 | 6 | 1 件 1 页 | 60 秒 |
| 电脑、相机、家电（1000+） | 12 | 360 | 10–12 | 2 件各 1 页 | 2 分钟 |

人也是这样：不会为一只 50 元的鼠标开 20 个详情页。

### 3.4 天花板在数据源

浏览器方案在 90 秒内能拿 120–360 张卡，但详情只能 6–12 件：一页 30 张、同平台串行、有频控、`totalResults` 为 `null`（站点不给全量视图）。再高一个数量级，得换目录接口、预抓缓存或多平台并行，调 agent 参数解决不了。此处与 [搜索问题排查指南](competition-web-search-fix-guide.md) 的 120 张/6 件（常规）、360 张（上限）口径一致，两文不再各自给一套数。

## 4. 流程

### 4.1 主循环（已实现）

```text
需求解析（品类/预算/硬条件/偏好）
   │
   ├─ 缺了就没法搜？ ──是──> 问 1 个问题（带 2–4 个选项）──> 回到解析
   │否
   ▼
生成查询（2 个词 × 1–2 种排序，排除已见 URL）
   ▼
搜索 → 分桶 A/B/C → 粗排 top-8 → triage（模型排一次，出待验证问题）
   ▼
按 3 件一批读详情 → 每批后判断，四选一：
   ├─ 展示      合格 ≥ 2–3 件且差异可解释
   ├─ 补搜      缺候选（换词/下一页）
   ├─ 补详情    缺事实（按缺口补，不按分数补）
   └─ 追问      缺用户取舍
```

### 4.2 追问只在三个时刻

1. 入口：不给就没法搜（「适配什么型号」「哪几天」）；
2. 有结果之后：只有用户能决定的取舍（「100 元内只有 1.5L，要容量还是预算？」）；
3. 空结果或全超预算：问「放宽哪一条」。

其余时候先给结果，把假设写在结果旁边。一次只问一个问题，带选项，不清空已有结果。Anthropic 的原话：`Ask first only when the search cannot be run without the missing fact`。

### 4.3 停止条件（四选一，代码判定）

1. 合格商品 ≥ 目标数（默认 3，比较场景 2–4）；
2. 连续 2 批新增合格 = 0；
3. 预算耗尽（搜索 4 次 / 详情 12 件 / 90 秒）；
4. 来源受限（`blocked`/登录/频控）→ 部分交付并说明范围。

模型只提议下一步，程序裁决。四条都由 `ShoppingWebSession.evaluateAndAct` 判定；追问优先于「达标即停」，但不再继续取数。

## 5. 粗选与详情

### 5.1 只有标题和价格时，粗选只能排除

能做的：排除错品类与配件、排除精确价超预算、用标题关键词做弱排序。
不能做的：确认「双层防烫」「1.7L」「适配 iPad Air 5」这类硬条件——这正是详情存在的理由。

### 5.2 分三桶

| 桶 | 判定 | 处理 |
| --- | --- | --- |
| A 确定淘汰 | 错品类、配件、精确价超预算、无货 | 不读 |
| B 确定够格 | 用户只说「品类 + 预算」，标题完全匹配，价格精确在预算内 | 卡片即结论，只读 1 件复核 |
| C 不确定 | 其余 | 详情预算的作用对象 |

约束越多，B 越小、C 越大，所以详情数量天然随需求变化，而不随品类变化。

### 5.3 件数由预估合格率 p 倒推

C 桶里每件读完详情确认合格的概率为 p，要以约 85% 把握拿到至少 2 件合格：

| 预估 p | 需要读 | 场景 |
| --- | --- | --- |
| 0.5 | 6 | 品类+预算明确，标题信号强 |
| 0.4 | 7 | 一条软约束 |
| 0.3 | 10 | 一条硬约束 |
| 0.2 | 14 | 两三条硬约束，标题不一定写 |
| 0.1 | 30+ | 约束很偏 |

p 越高，需要的件数越少。提高 p 比加大上限划算：解析卡片上的 `commentText`（评价数）和 `shopName`（自营/旗舰店），把 p 从约 0.25 抬到 0.4，件数就能从 10 降到 7。

### 5.4 3 件一批 + triage 一次

```text
搜索完成 → 程序分桶 → 规则粗排 8–12 个候选窗口（多样性：品牌/价格带/标题模式/店铺）
        → 模型 triage 一次：窗口内排序 + 每件一个待验证问题
        → 程序切片执行，每批 3 件，达标即停
```

- triage 只调一次，**不要每批都问**（每次模型往返 2–8 秒）；
- 第一批要「高先验 × 多样性」，三件太相似学不到信息；
- 第二批起按**缺口**选：比较表里还是 `unknown` 的维度决定读谁，不需要模型；
- 模型返回非法 ref 或超时 → 退化为规则 top-3 + 多样性约束，不阻塞流程；
- 用户点卡或贴链接 → 直接读 1 件，不占自动配额。

### 5.5 每条详情必须带一个待验证问题

没有问题的详情不开。读回来直接回答 `yes/no/unknown`，而不是「读了一堆参数不知道怎么用」。

```json
{"picks": [
  {"ref": "10809171724", "question": "是否双层防烫", "why": "标题写双层，89 元在预算内"},
  {"ref": "10809172561", "question": "是否 1.7L", "why": "标题只写大容量，95 元"}
]}
```

## 6. 与当前代码的对照（已实现）

| 原差距 | 位置 | 现在的实现 |
| --- | --- | --- |
| 每次搜索 `limit: 6` | `src/web-session.mjs` | 网页显式传 `limit: 30`；工具默认值 6 保持不变，不影响 MCP 契约 |
| `MAX_SEARCHES = 2`，单词 | `src/search-budget.mjs`、`src/web-session.mjs` | 常规 4 次（2 词 × 2 页），充分 12 次；请求去重键为「关键词、排序、页码、价格范围」 |
| `BATCH_SIZE = 3`、`MAX_CANDIDATES = 6` | `src/search-budget.mjs`、`src/deepseek.mjs` | 每批 3 件；详情常规上限 6、充分 12；`MAX_CANDIDATES` 抬到 12 |
| `compare()` 只有 `show/search/ask` | `src/deepseek.mjs` | 增加 `detail` 出边；`Assessment` 增加逐件 `answers` |
| 无 triage 步骤 | `src/deepseek.mjs`、`src/web-session.mjs` | 新增 `Triage` 契约与 `triageStep`，每轮只调一次，非法引用回退规则顺序 |
| 停止只靠额度 | `src/web-session.mjs` | 达到目标合格数、连续两批零增量、列表或详情额度耗尽、整轮时限、来源受限 |
| 无商品引用展示 | `src/product-registry.mjs`、`src/presentations.mjs`、`src/mcp-server.mjs` | 工具会话登记卡片与详情，`present_products`/`present_comparison` 校验引用并由服务端回填 |
| 无分桶与价格下限 | `src/web-products.mjs` | A/B/C 分桶、规则粗排、双边价格判定；B 桶只读 1 件详情复核 |
| 网页无取数统计 | `src/web-session.mjs`、`web/app.mjs` | 展示浏览卡片数、详情数、合格数、评论取样数与停止理由 |

## 7. 出处

固定提交与原文链接：

- [Anthropic commerce-agents](https://github.com/anthropics/commerce-agents)：`shopping-agent/skills/search-discovery/SKILL.md`（先搜/何时问/一轮一目标/3–6 件）、`shopping-agent/core/shopping_agent/tools/registry.py`（`max_uses: 3`、`present_products`、`present_comparison`）、`docs/safety.md`（`max_search_results` 截断、`max_tool_iterations`）
- [NVIDIA retail-shopping-assistant](https://github.com/NVIDIA-AI-Blueprints/retail-shopping-assistant)：`docs/TOOLS.md`（scope 去重、`STOP_TOOL_USE`、详情读前须有证据）、`docs/ASSISTANT_ARCHITECTURE.md`（证据边界）、`shared/configs/orchestrator/config.yaml`（10/36/10、90 秒、8 秒实测）
- [LangChain open_deep_research](https://github.com/langchain-ai/open_deep_research)：`src/open_deep_research/configuration.py`（6/10/5、`allow_clarification`）
- [dzhng/deep-research](https://github.com/dzhng/deep-research)：README（breadth 4 / depth 2）与 `src/deep-research.ts`（`ceil(breadth/2)`、每条取 5 个结果）
- Anthropic [multi-agent research system](https://www.anthropic.com/research/multi-agent-research-system)：3–5 个子智能体、3+ 并行工具调用、4×/15× token
- Anthropic [web_search 工具文档](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)：单事实查询 1–3 次、比较类 10 次以上
- [Perplexity Deep Research](https://www.perplexity.ai/hub/blog/introducing-perplexity-deep-research)：dozens of searches、3 分钟内
- OpenAI [deep research in ChatGPT](https://help.openai.com/en/articles/10500283-deep-research-in-chatgpt)：开始前可能先问澄清问题、可审阅并修改研究计划

## 8. 已知边界

- 上述外部项目使用自有目录或网页搜索，本项目用浏览器顺序读取苏宁，并行度与单次成本不同，数字只作参照。
- 详情数量、p 值和拐点页数都应在苏宁在线测量后回填，本文给的是初始值；代码已按初始值实现。2026-12-03 首轮实测：B 桶 3 次列表/74 张卡/1 件详情/19.5 秒，C 桶 2–3 次列表/60–74 张卡/3 件详情/9–13 秒，仍不足以确定 p 值拐点。
- 评论取样只读取入围款第 1 页，并保留实际页数与范围；不把一页样本当作全部历史评价。
- 网页与 MCP 共用商品引用登记和展示校验（`src/product-registry.mjs`、`src/presentations.mjs`），但网页的对话状态仍只保存在单进程内。
- 本设计没有覆盖交易环节（加购、下单、支付），那部分需要单独的确认与授权设计。
