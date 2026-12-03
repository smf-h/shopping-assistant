# 购物助手：真实商品搜索、详情、规格与评论工具

使用 Playwright（浏览器自动化框架）、真实 Chrome 和人工登录，为购物 Agent（智能体）提供商品数据。已实现 JavaScript 接口、MCP（模型上下文协议）服务和接入 DeepSeek 的单页购物网页。

在仓库根目录配置 `.env.local` 后运行 `npm run web`，打开 `http://127.0.0.1:4173/`。 [网页版启动与演示](docs/competition-web.md)

选购会话、对话与商品结果保存在本机 `data/session/web-session.json`，关停并重启服务后自动恢复；点击「开始新选购」会删除该记录。浏览器里等待人工操作的任务只属于原进程，重启后不能恢复，页面会明确标记中断。记录默认路径可用 `SHOPPING_SESSION_FILE` 覆盖。

**其他 Agent 接手先读：[调研与 Agent 接手报告](docs/agent-data-sources.md)。** 报告包含 API v2（第 2 版工具接口）、状态处理、缓存与浏览器生命周期，以及可直接读取的[搜索样例](docs/examples/suning-search-v3-page-1.json)、[电热水壶详情](docs/examples/suning-detail-v2-kettle.json)和[三商品历史样例](docs/examples/suning-wireless-mouse-3-products.json)，无需依赖聊天上下文或临时目录。

**本次会话的完整方案：[购物助手比赛版：调研总报告与完整交付流程](docs/shopping-assistant-overall-design.md)。** 汇总最终限时范围、最新七工具能力、GitHub 调研、Agent 流程、动态参数、界面、演示与验收；区分已实现工具和待开发产品流程。

后续推荐能力与界面开发参考：[Agent 流程调研与详细交付方案](docs/agent-workflow-delivery-research.md)。包含七个 GitHub 仓库的源码对照、需求到推荐的完整流程、人工恢复与证据校验，以及逐阶段交付和验收标准；属于调研设计，尚未实现。

多品类界面参考：[动态参数展示与比较维度调研](docs/multicategory-ui-research.md)。说明如何按品类、用途、用户条件和实际资料生成参数、表单与追问；鼠标图仅为历史场景，不作为通用组件字段。

## 当前支持范围

| 来源 | 搜索 | 详情 | 实际边界 |
| --- | --- | --- | --- |
| 苏宁 | 分页、综合/价格排序、价格区间、排除已见链接 | 基础详情已验证鼠标和电热水壶；新增逐规格与评论工具 | 逐规格只读初始页 SKU（商品编号）及同一配送地区的可售状态，数量未知；评论按范围和页码读取，逐条标记正文完整性 |
| Apple 中国官网 | 未接入 | 已验证 Vision Pro 规格模板 | 16 组官方参数和脚注；仅作参数核对，不提供报价、库存或评论 |
| 当当 | 未接入 Agent 搜索 | 有条件可用 | 研究及 CLI（命令行）取得参数和选项；后续 MCP 复测返回 HTTP 405 |
| 淘宝 | 未接入 Agent 搜索 | 有条件可用 | 人工登录后首次取得起价、规格、图片和可见评论；关闭重开后访问异常 |

京东频控、天猫访问异常、拼多多详情未取得，均未列为可用来源。实际支持范围以 `list_sources` 为准，完整边界见[接手报告](docs/agent-data-sources.md#2-来源能力与商品身份)。

## 1. 安装

需要 **Node.js 22.9+，或 20.17+ 的 20.x 版本**，以及 Chrome。在项目目录的 PowerShell（命令行）执行：

```powershell
npm install
```

工具使用独立的 `.playwright/<平台>-profile/` 浏览器资料，不占用日常 Chrome 配置。同一平台一次一个任务，多个进程争用资料目录会明确报错。会话资料、`data/` 和临时证据被 Git 忽略；可移交样例与回执位于 `docs/examples/`、`docs/evidence/`。

## 2. 搜索与读取详情

搜索苏宁第 2 页，按价格升序、40–100 元区间读取最多 30 件，并强制本次重新采集：

```powershell
npm run search -- --query "无线鼠标" --page 2 --limit 30 --sort price_asc --min-price 40 --max-price 100 --cache-mode refresh
```

`page` 为 1–100，`limit` 为 1–30；此命令行默认 12，MCP/JavaScript 接口默认 6。排序支持 `relevance`（综合，默认）、`price_asc`（价格升序）、`price_desc`（价格降序）。价格边界最多两位小数且不超过一亿元，最低价可为 0、最高价须大于 0。`--exclude-url "<完整苏宁商品链接>"` 可重复传入，最多 300 条，按完整链接排除已见报价，保留不同店铺。`npm run collect:suning -- ...` 使用同一搜索入口和参数。

搜索结果为 `schemaVersion:3`，含实际页码、下一页、已加载/返回/省略数量和去重依据。按 `pagination.hasNextPage/nextPage` 继续；一次返回 30 件不等于已读完一页。价格区间采用平台筛选口径，优惠展示价或其他规格的到手价可能不同。

取得候选后，按其真实商品链接逐件读取详情：

```powershell
npm run detail -- --url "https://product.suning.com/0000000000/10809171724.html"
```

也支持已验证的 Apple 官方规格链接：

```powershell
npm run detail -- --url "https://www.apple.com.cn/apple-vision-pro/specs/"
```

基础详情为 `schemaVersion:2`，包含参数、选项、价格语义、图片、来源、采集时间、缺失项和警告；`selection` 仍标记 `stockStatus:"not_read"`，苏宁基础详情仍未读取评论正文。需要逐规格可售状态或分页正文时，另调用第 3 节两个专用工具，其结果不回写基础详情或历史文件。`partial` 仍有有效数据，检查 `missingFields` 后使用。起价、区间价和含优惠说明的价格保留原意，图片链接不等于完成 OCR（图片文字识别）。

搜索和基础详情的 MCP/JavaScript 默认 `cacheMode:"prefer_cache"`，优先读取 5 分钟内快照；评论工具默认 `refresh`，可显式选择缓存；逐规格工具每次实时读取、不接受 `cacheMode`。`refresh` 强制重新采集且失败不回退；`only_cache` 只读快照，允许显式返回 `stale:true` 的过期记录，无记录为 `cache_miss`，不启动浏览器。缓存保持原 `collectedAt`，不能把缓存命中描述为本次访问网站。搜索和详情 CLI 均默认 `refresh`，也均支持 `--cache-mode prefer_cache` 或 `--cache-mode only_cache`。

搜索和详情 CLI 遇登录时由用户在原浏览器标签页完成，脚本自动尝试恢复；`--timeout-seconds` 默认 600，可设 15–1800 秒，同时设置此次人工等待上限和会话有效期。单次浏览器操作仍默认 60 秒。当前不提供历史价格序列、自动加购、下单或支付。

## 3. 接入Agent

| MCP 工具 | 用途 |
| --- | --- |
| `list_sources` | 查看来源能力、限制及搜索参数范围 |
| `search_products` | 苏宁搜索，支持分页、排序、价格区间、已见链接排除及缓存模式 |
| `get_product_detail` | 读取支持来源的真实商品链接 |
| `get_product_variants` | 逐个读取苏宁初始页 SKU 的价格、同一地区可售状态及覆盖范围 |
| `get_product_reviews` | 按当前商品或关联系列范围，分页读取评论正文与可见追评 |
| `present_products` | 按本次会话已取得的商品引用展示卡片，服务端回填价格、图片与链接 |
| `present_comparison` | 展示 2–4 个入围款的对比，维度值从商品规格回填 |
| `resume_product_detail` | 人工操作后恢复同一搜索、详情、逐规格或评论任务 |
| `close_browser_session` | 显式关闭不再需要的待操作任务 |

现有五工具保留，新增规格、评论、商品展示与对比四项，共九个；MCP 服务版本为 `2.2.0`，正常输出仍有 `apiVersion:2`，并声明 `outputSchema`（输出结构）和执行严格校验。逐规格和评论数据各为 `schemaVersion:1`，用 `kind:"product_variants"/"product_reviews"` 区分。展示工具只接受本次工具会话已经取得的完整商品链接或唯一商品编号；同编号多店报价必须用链接区分，未知或重复引用整体拒绝展示，价格与图片不会由模型填写。先检查 MCP `isError`，再读取 `structuredContent.status/data`；`list_sources` 返回来源对象，没有 `status`。`content[0].text` 是同一业务对象的 JSON 字符串。

启动标准输入/输出服务：

```powershell
npm run mcp
```

支持 MCP 的宿主可参考以下配置，替换成本机仓库路径；宿主之间的格式可能不同：

```json
{
  "mcpServers": {
    "shopping-products": {
      "command": "node",
      "args": ["C:/Users/yejunbo/Desktop/shopping-assistant/src/mcp-server.mjs"]
    }
  }
}
```

搜索的完整输入示例：

```json
{"query":"无线鼠标","page":1,"limit":12,"sort":"price_asc","minPrice":40,"maxPrice":100,"excludeProductUrls":[],"cacheMode":"refresh","timeoutMs":60000}
```

调用顺序为查看来源 → 搜索候选 → 根据 `productUrl` 逐件读取详情。遇到 `needs_login_or_verification/not_ready/wrong_page`，保留返回的 `sessionId/targetUrl/expiresAt`，用户完成操作后在同一进程恢复。会话默认从任务创建起 10 分钟过期，恢复不续期，进程重启后编号失效。`blocked/unavailable/timeout/cancelled/expired` 为终结结果，没有成功数据或可恢复会话，完整规则见[接手报告](docs/agent-data-sources.md#5-状态人工恢复与资源生命周期)。

需要核对款式是否可售时，调用：

```json
{"name":"get_product_variants","arguments":{"url":"https://product.suning.com/0000000000/10809171724.html","limit":10}}
```

`limit` 默认 10、范围 1–30。工具仅覆盖初始页列出的不同 SKU，已读取的配送地区保持一致；`coverage` 说明发现、返回、实际访问及截断数量。可售状态包括“有货/无货/本地区暂不销售/已下架”；`discontinued`（已下架）与 `out_of_stock`（无货）分开记录，下架页隐藏的价格和地区为未知。`availability.quantity` 始终为 `null`。未访问的禁用选项没有确认后的链接与价格。它不枚举所有属性组合，也不把数量控件上限当剩余库存，详见[逐规格研究](docs/suning-variants-research.md)。

需要阅读评价时，调用：

```json
{"name":"get_product_reviews","arguments":{"url":"https://product.suning.com/0000000000/10809171724.html","scope":"current_product","page":1,"limit":20,"cacheMode":"refresh"}}
```

默认 `scope:"current_product"`（仅当前商品），`page` 为 1–100；`limit` 默认和最大均为 20，它是返回上限，已观察到的站点每页实际 10 条。`cluster_all` 包含系列其他型号，逐条 `productId` 标识实际商品。按 `pagination.hasNextPage/nextPage` 继续，按每条 `textComplete` 判断全文是否确认；为 `null/false` 时，`missingFields` 包含 `"fullText"`。可见追评与商家回复分别保存，不能把追评当商家回复，也不能把一页样本当全部历史评价。字段及限制见[评论研究](docs/suning-reviews-research.md)。

业务代码可直接使用 `ShoppingAgentTools`，无需绑定特定大模型：

```javascript
import { ShoppingAgentTools } from './src/agent-tools.mjs';
const tools = new ShoppingAgentTools();
const controller = new AbortController();
const result = await tools.searchProducts(
  { query: '无线鼠标', limit: 3, cacheMode: 'refresh' },
  { signal: controller.signal },
);
console.log(result);
// 服务继续持有 tools；人工操作后在同一实例调用 resumeProductDetail({ sessionId })。
// 应用退出时执行：await tools.close();
```

正常任务归还浏览器，保留 120 秒闲置期供同平台下一次调用复用。单次浏览器操作默认 60 秒，输入 `timeoutMs` 可设 1,000–120,000 毫秒；JavaScript 方法支持 `AbortSignal`（取消信号），MCP 取消也传入同一机制。受限、超时、取消、过期或显式关闭任务会关闭浏览器；`tools.close()` 终止整个实例并清理待操作和闲置资源。同平台调用依次等待，人工等待也占用平台。

当前工具在使用者电脑运行，登录资料留在本地。多人网站需要另做每位用户的浏览器与登录隔离。

## 4. 验证工具

本地检查不访问电商网站；浏览器测试使用本地响应页面，需要 Chrome：

```powershell
npm run check
npm test
```

运行 `npm run check` 和 `npm test` 验证本地版本。测试覆盖输入输出契约、分页与缓存、规格与评论、商品引用展示、人工恢复、取消及资源清理，以及网页版的搜索预算、粗选、详情核对与停止条件。2026-12-03 的苏宁与 DeepSeek 联调记录保留了当时的搜索覆盖及耗时。[搜索在线实测](docs/evidence/web-search-live-2026-12-03.json)

新增规格与评论之前，五工具基础版本曾完成 67 项测试；这是历史基线，当前测试总数以本次命令输出为准。

需要确认实时来源时，运行基础工具层验收：

```powershell
npm run verify:tools
```

该命令使用官方 MCP 客户端执行多页搜索、筛选、缓存与鼠标/电热水壶详情，保存新回执至 `data/verification/`。受限或验收不符会失败。[2026-11-29 真实验收回执](docs/evidence/tool-layer-v2-2026-11-29.json)记录：三页取得 90 件不同搜索候选，未批量展开 90 件完整详情；实际展开的鼠标、电热水壶分别取得 15、23 项参数。9 次浏览器调用只新开 1 次，另 1 次缓存命中不访问网站。40–100 元升序首 12 件中 11 个明确价有序且在区间内，另 1 件优惠价含义不明；筛选末页无下一页，降序 12 个明确价有序。它证明当次采集，不代表现在的现价。

`npm run verify:agent` 保留为较小的搜索后单件详情验证，也可用 `-- --url "<已支持链接>"` 验证指定详情；它不等于完整工具层验收或推荐 Agent。

新增规格与评论工具使用独立真实联调入口：

```powershell
npm run verify:extended
```

[本轮七工具扩展验收回执](docs/evidence/extended-tools-2026-11-29.json)已通过：鼠标初始页 8 个选项中，4 个有货、2 个本地区暂不销售、2 个已下架；水壶 15 个选项中，14 个有货、1 个本地区暂不销售。分别实际访问 6、14 个选项页面，未访问的地区限制选项保留独立来源；两者均未因返回上限截断，只覆盖初始页选项。页面地区为“浙江杭州上城区全区”，下架页隐藏的地区仍为 `null`，库存数量仍未知。

鼠标当前商品前两页共 20 个不同评价编号，逐条 `textComplete:true`；页面当前商品总数为 192。显式关联系列首页读到 10 条、含其他型号和 1 条追评，其总数为 10,810；水壶首页读到 10 条、当前商品总数 227，首条正文 289 个字符。这些是已读取页面样本，未穷尽全部历史评价。6 次浏览器调用只新开 1 次，另 1 次评论缓存命中保留原采集时间。

可直接查看[鼠标逐规格样例](docs/examples/suning-variants-v1-mouse.json)、[水壶逐规格样例](docs/examples/suning-variants-v1-kettle.json)及[鼠标评论首页](docs/examples/suning-reviews-v1-mouse-page-1.json)；六份完整样例和统计口径见[接手报告第 7.3 节](docs/agent-data-sources.md#73-七工具扩展真实验收)。上面的五工具历史回执没有验证新增接口。

## 5. 独立登录与旧命令

```powershell
npm run browser:login -- --platform taobao
```

使用者只在平台网页内输入账号、密码和验证码，完成独立登录后回终端按 Enter 保存。人工登录不保证解除访问限制；有待恢复任务时，直接在它原来的标签页操作，保持原工具进程。

京东旧搜索命令保留用于后续人工验证，目前不是成功来源：

```powershell
npm run collect:jd -- --query "无线鼠标" --limit 6
```

## 代码位置

- `src/contracts.mjs`、`src/extended-contracts.mjs`：版本、输入输出及一致性校验。
- `src/agent-tools.mjs`：工具调度、缓存和人工任务。
- `src/mcp-server.mjs`：九工具协议、输出校验和退出清理。
- `src/search-budget.mjs`：查询数、卡片数、详情数与整轮时限的预算分档。
- `src/product-registry.mjs`、`src/presentations.mjs`：工具会话内的商品引用登记、`present_products`/`present_comparison` 校验与回填。
- `src/session-store.mjs`：网页选购会话的本机持久化，含原子写入、损坏记录隔离与清理。
- `src/web-session.mjs`、`src/web-products.mjs`、`web/app.mjs`：网页版查询计划、分桶粗排、三件一批详情、四路决策与结果展示。
- `src/browser-pool.mjs`、`src/browser.mjs`：浏览器复用、闲置关闭及资料互斥。
- `src/snapshot-cache.mjs`：带时间和过期标记的快照缓存。
- `src/suning.mjs`、`src/details/`：搜索及各来源详情适配器。
- `src/suning-variants.mjs`、`src/suning-reviews.mjs`：逐规格可售状态及分页评论适配器。
- `src/product-detail.mjs`、`src/sources.mjs`：价格和缺失字段、来源与链接校验。
- `docs/agent-data-sources.md`：接手步骤、完整契约、证据和历史边界。
