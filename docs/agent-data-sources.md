# 购物助手真实商品数据：调研与 Agent 接手报告

更新日期：2026-11-29。适用于商品展示、购物 Agent（智能体）工具接入、人工登录恢复和平台适配。当前接口以 [contracts.mjs](../src/contracts.mjs)、[扩展契约](../src/extended-contracts.mjs)、[sources.mjs](../src/sources.mjs) 和运行时 `list_sources` 为准。历史价格、参数和采集时间保持原样。

## 1. 接手步骤与完成条件

现有实现是商品数据工具层：Playwright（浏览器自动化）打开真实 Chrome，从已适配网页读取商品，通过 JavaScript 接口或 MCP（模型上下文协议）交给调用者。大模型推荐、产品界面和多人部署尚未实现。

1. **选择离线或联网。** 仅展示已有数据时读取第 7 节正式样例；搜索、基础详情和评论需要重新采集时使用 `cacheMode:"refresh"`，逐规格工具始终实时读取。完成条件：明确数据来自历史文件、缓存还是本次浏览器读取。
2. **确认来源。** 先调用 `list_sources({})`。默认用苏宁搜索与详情；Apple 只作已验证模板的官方参数参考；淘宝、当当是有条件适配器。完成条件：选择实际支持的来源和链接，不把旧命令入口当作成功证明。
3. **按接口读取。** MCP 按第 3 节解包；后端按第 6 节持有 `ShoppingAgentTools` 实例。搜索返回候选卡片，基础详情、逐规格可售状态和分页评论分别按链接调用。完成条件：先处理协议错误，再处理业务状态；检查规格地区与覆盖范围、评论范围与完整性，保留同一实例供人工恢复和浏览器复用。
4. **按证据交付。** 依第 4、5 节说明采集时间、缓存标记、价格原文、缺失项和质量问题。完成条件：每件商品都有来源，未知字段仍是未知，终结状态不会被描述为采集成功。

实时工具需要 Node.js 22.9+（或 20.17+ 的 20.x 版本）、Chrome 和 `npm install`。离线 JSON（数据文件）可直接读取；图片仍是外部 URL（网址），没有随样例保存图片文件。

## 2. 来源能力与商品身份

| 来源 | 已验证能力 | 使用边界 |
| --- | --- | --- |
| 苏宁 | 关键词分页、综合/价格排序、价格区间、已见链接排除；基础详情；新增逐规格和分页评论工具 | 逐规格仅初始页选项、同一页面配送地区，库存数量未知；评论分当前商品/关联系列并标记正文完整性；其他品类模板和地区仍需实测 |
| Apple 中国官网 | Vision Pro 技术规格模板，16 组规格及完整脚注；历史 MCP 已验证 | `sourceRole:"manufacturer_specs"`；没有商家报价、库存或评论；不提供综合商品搜索 |
| 淘宝 | 人工登录后首次取得标题、起价、4 个规格选项、图片与 2 条当前可见评论 | 关闭重开后访问异常；未接入关键词搜索；该样例没有结构化参数表 |
| 当当 | 研究及 CLI（命令行）曾读取价格、4 项商家参数与 10 个颜色选项 | 后续 MCP 复测返回 HTTP 405；未接入关键词搜索；商家参数存在错误 |

京东详情进入频控页，天猫样例访问异常，拼多多两个登录后样例只返回售罄占位，抖音未取得可用消费商品详情。它们不在可用详情来源中。按用户要求保持少量可用来源，接手时无需重新铺开所有电商调研。

详情只接受下列原始 HTTPS 链接。工具去除跟踪参数，拒绝账号凭据、非 443 端口、短链接和其他域名。

| 来源 | 支持的链接范围 |
| --- | --- |
| 苏宁 | `https://product.suning.com/<店铺编号>/<商品编号>.html` |
| 淘宝 | `https://item.taobao.com/item.htm?id=<数字商品编号>` |
| 当当 | `https://product.dangdang.com/<数字商品编号>.html` |
| Apple | 仅 `https://www.apple.com.cn/apple-vision-pro/specs/` |

苏宁店铺路径属于商品身份：同 SKU（商品编号）在不同店铺的报价分别保留，使用完整规范化链接去重。Apple 的 `productId:"apple-vision-pro"` 是产品家族标识，与商家报价合并前需核对芯片代际、型号和配置。

按需查原始调研：[苏宁等初步来源](public-source-probe.md)、[苏宁搜索参数验证](suning-search-validation.md)、[苏宁逐规格](suning-variants-research.md)、[苏宁评论](suning-reviews-research.md)、[Apple](apple-detail-research.md)、[淘宝](taobao-detail-research.md)、[当当](dangdang-detail-research.md)、[京东](jd-detail-research.md)、[拼多多及抖音](pdd-douyin-detail-research.md)。这些报告各自记录当次观察，不代表此刻网站仍可访问。

## 3. API v2 与七个 MCP 工具

### 3.1 启动、解包与输出校验

在仓库根目录执行 `npm run mcp`，启动 stdio（标准输入/输出）服务，当前服务版本为 `2.1.0`。Agent 宿主的命令为 `node`，参数为本仓库绝对路径加 `/src/mcp-server.mjs`；通用配置见 [README](../README.md#3-接入agent)。stdout（标准输出）只承载 MCP，日志写 stderr（标准错误）。

七个工具均声明 `outputSchema`（输出结构），实现还使用严格的 Zod（数据校验库）检查输入和输出，包括商品身份、价格类型、数量、缓存来源及状态间的一致性。非法输入及解析、保存、清理错误保留具体原因并抛出。

先检查 MCP 响应的 `isError`：为 `true` 时读取错误内容，不按成功数据解包。正常响应的 `structuredContent` 是业务对象，`content[0].text` 是同一对象的 JSON 字符串。直接调用 JavaScript 方法得到的就是业务对象。

正常业务输出含 `apiVersion:2`。`list_sources` 没有 `status`；其余工具使用第 5 节状态。版本层次分别为：工具协议 `apiVersion:2`、搜索数据 `schemaVersion:3`、基础详情 `schemaVersion:2`，新增逐规格和评论数据各为 `schemaVersion:1`，用 `kind` 区分数据种类。新增工具保留原有五工具的输入与数据结构。

### 3.2 七工具及输入

| MCP 工具 | 输入 | 输出与用途 |
| --- | --- | --- |
| `list_sources` | `{}` | `{apiVersion,sources,unsupportedSources,note}`；查看支持范围和 `searchCapabilities`（搜索能力） |
| `search_products` | 见下表 | 苏宁候选卡片、实际分页、筛选、去重与缓存依据；不自动展开详情 |
| `get_product_detail` | `{url,cacheMode?,timeoutMs?}` | 支持来源的详情；`ok` 或 `partial` 都有有效 `data` |
| `get_product_variants` | `{url,limit?,timeoutMs?}` | 苏宁逐规格实时可售状态；不接受缓存参数，见第 3.4 节 |
| `get_product_reviews` | `{url,page?,limit?,scope?,cacheMode?,timeoutMs?}` | 苏宁指定范围的分页评论正文，见第 3.5 节 |
| `resume_product_detail` | `{sessionId}` | 继续同一搜索、详情、逐规格或评论任务，沿用原始条件、缓存模式和单次超时设置 |
| `close_browser_session` | `{sessionId}` | 显式关闭不用的待操作任务；返回 `{apiVersion:2,status:"closed",sessionId}`，可重复关闭 |

`sessionId` 是工具实际返回的 UUID（通用唯一标识符）。所有输入拒绝未定义字段。搜索参数如下：

| 参数 | 约束与默认值 |
| --- | --- |
| `query` | 字符串，去除首尾空白后 1–100 个字符；搜索请求合并连续空白 |
| `platform` | 仅 `"suning"`，默认苏宁 |
| `page` | 整数 1–100，从 1 开始，默认 1；实际页数以页面为准 |
| `limit` | 每次返回上限，整数 1–30，默认 6 |
| `sort` | `"relevance"`（综合，默认）、`"price_asc"`（价格升序）、`"price_desc"`（价格降序） |
| `minPrice` / `maxPrice` | 可省略；最多两位小数，均 ≤100,000,000 元；最低价可为 0，最高价须 >0；同时设置时最低价 ≤最高价 |
| `excludeProductUrls` | 默认 `[]`，最多 300 条支持的苏宁完整商品链接；规范化后排除已见报价，保留不同店铺 |
| `cacheMode` | `"prefer_cache"`（默认）、`"refresh"`、`"only_cache"`；见第 4 节 |
| `timeoutMs` | 可省略；单次浏览器操作默认 60,000 毫秒，可设整数 1,000–120,000；人工等待期限另见第 5 节 |

### 3.3 搜索结果与继续读取

搜索成功的 `data` 为 `schemaVersion:3`，含 `query/platform/collectedAt/sourceUrl/count/products`，以及：

| 字段 | 含义与调用者动作 |
| --- | --- |
| `filters` | 已核对页面实际应用的 `sort/minPrice/maxPrice`；未设价格边界为 `null` |
| `pagination.page/totalPages/totalResults` | 实际页码、可读到的总页数和总结果数；未知为 `null`；当前适配器没有可靠总结果数 |
| `pagination.hasNextPage/nextPage` | 是否有下一页和工具可请求的下一页；未知为 `null`；页码 100 不再提供下一页编号 |
| `pagination.cardsOnPage/returnedCount/requestedLimit` | 本次已加载卡片数、返回数和请求上限；已加载卡片数不等于网站固定页大小 |
| `pagination.omittedOnPage` | 已加载且未被排除，但超过本次返回上限的候选数 |
| `deduplication.duplicateCards/excludedPreviouslySeen` | 重复卡片数和本次因排除列表过滤的已见报价数 |
| `priceNote/warnings` | 页面价格口径、懒加载、截断和筛选限制，交付时保留 |

商品卡片使用 `sku/productUrl/title`、`price/priceText/priceStatus`、`shopName/commentText/imageUrl/sourceUrl/collectedAt`。`price` 是明确展示单价或 `null`，`priceStatus` 分别为 `displayed` 或 `not_available`；带“到手价”等额外含义的价格保留原文，数值可能为 `null`。详情里的 `price` 是对象，不能与卡片数值混用。

搜索同时检查来源域名、关键词和 DOM（页面结构）中的已应用页码、排序、价格条件。网站 AJAX（异步更新）可能使地址栏参数落后，分页与筛选依据采用已核对的页面控件。价格区间采用平台搜索规则，优惠价、起价、其他规格和地区的最终价格仍需核对。

调用顺序：`list_sources` → `search_products` → 按真实 `productUrl` 顺序调用 `get_product_detail`。需要更多候选时，根据分页信息请求下一页，把已见完整链接加入 `excludeProductUrls`；同页仍有候选时，可提高 `limit` 或带排除列表再次读取。一次返回 30 件不表示穷尽一页，同页可能继续懒加载。

示例 MCP 搜索参数：

```json
{"name":"search_products","arguments":{"query":"无线鼠标","page":1,"limit":12,"sort":"price_asc","minPrice":40,"maxPrice":100,"cacheMode":"refresh"}}
```

再将当前结果中的真实链接传入详情，例如：

```json
{"name":"get_product_detail","arguments":{"url":"https://product.suning.com/0000000000/10809171724.html","cacheMode":"refresh"}}
```

### 3.4 逐规格可售状态

`get_product_variants` 只接受第 2 节的苏宁原始链接；`limit` 为整数 1–30、默认 10，`timeoutMs` 范围同搜索。工具每次实时读取，不接受 `cacheMode`，也不写入或读取快照缓存，结果 `cache.enabled:false`。

```json
{"name":"get_product_variants","arguments":{"url":"https://product.suning.com/0000000000/10809171724.html","limit":10}}
```

`data.kind:"product_variants"`、`schemaVersion:1`。顶层 `productId/productUrl/title` 保留原目标；`region` 是原页面当前配送地区，不会替用户更改地址。`variants` 首条为原商品选中页，其余按初始页的不同 SKU 选项读取；切换后核对真实链接、SKU、已选项、价格和地区。同一结果保持原店铺，已读取的地区须与原地区一致；下架页等隐藏地区的条目保留 `region:null` 并标记缺失，不能沿用原地区冒充已读取。

| 字段 | 含义与使用规则 |
| --- | --- |
| `variants[].productId/productUrl/label` | 真实 SKU、实际导航核对后的链接和选项文字；未访问的受限选项 `productUrl:null` |
| `selectedOptions/price/region/collectedAt` | 当前实际选中项、基础价格契约、页面地区及该条采集时间 |
| `availability.status/displayText` | `in_stock`（有货）、`out_of_stock`（无货）、`not_sold_in_region`（本地区暂不销售）、`discontinued`（已下架）或 `unknown`；明确状态保留页面原文 |
| `availability.quantity` | 始终为 `null`；数量控件的最大可购买值不能证明剩余库存 |
| `source` | `selected_page`（原选中页）、`visited_option`（实际访问选项）或 `option_restriction`（只读到选项限制） |
| `coverage.discovered/returned/visited/truncated` | 初始页不同 SKU 数、返回数、实际读页数及是否因上限截断；计数与条目一致 |
| `coverage.scope` | 固定 `initial_page_options`，只覆盖初始页列出的关联 SKU，不递归扩展或推测全部属性组合 |
| `missingFields` | 始终含 `inventoryQuantity`；可售状态或地区未知时还含 `availability/region` |

未访问的 `option_restriction` 只保留明确地区限制或未知，价格为未知，不能当作实际访问后确认的“有货/无货”。库存数量始终未知，因此这类结果返回 `partial`，仍可使用已确认信息。网页操作、等待条件与真实观察见[逐规格研究](suning-variants-research.md)。

实际访问的选项也可能进入下架页：页面 `#xjdiv` 明确“此商品已下架查看同类”时，返回 `source:"visited_option"`、`availability.status:"discontinued"` 和原文。它优先于无货判定；隐藏的价格为 `unknown`、金额为 `null`，隐藏的地区为 `null`，不把下架解释成零库存或原地区仍可购买。

### 3.5 分页评论正文

`get_product_reviews` 同样只接受苏宁链接。`page` 为整数 1–100、默认 1；`limit` 为整数 1–20、默认 20，是返回上限，不是站点页大小。已观察到站点实际每页 10 条，按返回的 `loadedCount` 使用。`cacheMode` 默认 `refresh`，可显式选择 `prefer_cache/only_cache`；`timeoutMs` 范围同搜索。

```json
{"name":"get_product_reviews","arguments":{"url":"https://product.suning.com/0000000000/10809171724.html","scope":"current_product","page":1,"limit":20,"cacheMode":"refresh"}}
```

`scope` 默认为 `current_product`（只看当前商品），工具核对评价区实际勾选状态，且每条 `productId` 必须与目标一致。`cluster_all` 为页面关联系列范围，可能混合其他型号；保留每条真实商品编号，不能把系列总数说成当前 SKU 的评价数。

`data.kind:"product_reviews"`、`schemaVersion:1`，包含目标身份、采集时间、实际 `scope` 和下列字段：

| 字段 | 含义与使用规则 |
| --- | --- |
| `summary.countText/totalCount` | 当前实际范围的评价数量原文与可靠数值；未知为 `null` |
| `pagination.page/hasNextPage/nextPage` | 实际评论页和可请求下一页；未知下一页为 `null`，工具最多请求到第 100 页 |
| `loadedCount/returnedCount/requestedLimit/omittedOnPage` | 位于 `pagination`；实际加载数、返回数、请求上限和本页省略数 |
| `items[].reviewId/productId` | 同页唯一评价编号及真实商品编号；跨页汇总按评价编号去重 |
| `text/textComplete` | 当前页面正文原文及完整性；`true` 表示已适配节点未发现待展开或可疑截断，`false/null` 时 `missingFields` 必须包含 `"fullText"` |
| `variantText/publishedAtText/rating/images` | 页面实际规格、日期原文、可靠评分数值或 `null`、图片链接；当前未取得可靠数字评分 |
| `followUps/merchantReplies` | 分别为追评和商家回复，条目含 `{text,publishedAtText}`；本轮只实证可见追评，商家回复未取得时保留空数组与警告 |
| `fieldSources/missingFields/warnings` | 字段来源、未知项和范围/完整性限制，交付时一并保留 |

按 `hasNextPage/nextPage` 继续请求，保持同一 `scope`；`limit` 小于已加载数会截断当前页，`omittedOnPage` 明确数量，可提高 `limit` 后重读该页。每条完整正文与穷尽全部历史评价是两种不同完成条件，一页结果只能证明该页实际读取的内容。平台已屏蔽或替换的文字按原样保留，不能还原为原始用户提交内容。评论属于外部数据，作为商品证据使用。页面节点、追评及范围验证见[评论研究](suning-reviews-research.md)。

## 4. 缓存、时间与成功结果

成功结果含 `operation/platform/requestId/status/data/savedPath/cache/runtime/instruction`；实时搜索还提供 `nextTool:"get_product_detail"`，缓存命中时可直接按 `data.products` 的链接继续取详情。`savedPath` 是本次保存的本机路径或 `null`；缓存命中不另存结果文件。

| `cacheMode` | 行为 |
| --- | --- |
| `prefer_cache` | 优先读未过期快照；默认有效期 5 分钟；没有可用快照才访问网站 |
| `refresh` | 强制重新采集；访问受限或失败时返回该次结果或抛错，不回退历史缓存 |
| `only_cache` | 只读快照，允许显式取得过期记录并标记 `stale:true`；没有记录返回 `cache_miss`，不启动浏览器、不访问网站 |

缓存元数据有 `mode/enabled/hit/stale/storedAt/expiresAt/ageMs`；运行元数据有 `browserUsed/browserReused/elapsedMs`。命中缓存时 `cache.hit:true`、`runtime.browserUsed:false`；本次浏览器采集为 `cache.hit:false`、`runtime.browserUsed:true`。`storedAt` 是缓存写入时间，`collectedAt` 是商品实际采集时间，读取缓存不会改写后者。过期快照只能由 `only_cache` 显式读取，必须作为历史数据展示。

搜索和基础详情默认 `prefer_cache`，评论默认 `refresh`；逐规格固定实时、不缓存。搜索缓存区分关键词、页码、排序、价格区间、返回上限和规范化排除列表；基础详情按规范化完整链接区分；评论缓存区分规范化链接、范围、页码和返回上限。默认快照在 `data/cache/`，每个键保留最新快照，不是历史价格序列。缓存损坏或契约不符时直接暴露错误。

## 5. 状态、人工恢复与资源生命周期

| `status` | 含义与下一步 |
| --- | --- |
| `ok` | 有效搜索结果，或没有缺失字段的详情/规格/评论结果；正常任务已归还浏览器供复用 |
| `partial` | 详情、逐规格或评论含有效 `data`，但 `missingFields` 非空；保留缺失项和警告后使用；正常任务已归还浏览器 |
| `needs_login_or_verification` | 用户在专用浏览器的原标签页完成登录或验证，再恢复 |
| `not_ready` | 尚未出现已适配区域，交给用户检查后恢复 |
| `wrong_page` | 当前商品、店铺或搜索条件与任务不符；在原标签页打开 `targetUrl` 后恢复 |
| `blocked` | 频控或访问异常；任务终结并关闭浏览器，保留限制原因 |
| `unavailable` | 初始页面返回其他 HTTP 4xx/5xx；任务终结，查看 `httpStatus` |
| `empty` | 页面没有匹配商品；任务结束并归还浏览器 |
| `cache_miss` | 只读缓存没有记录；未访问网站，可由调用者决定是否另发采集请求 |
| `timeout` / `cancelled` / `expired` | 单次操作超时、调用取消或人工等待过期；任务终结并关闭浏览器，重新读取需新建任务 |
| `closed` | 指定任务已显式关闭 |

三个待人工处理状态含 `sessionId/targetUrl/expiresAt/message/nextTool/instruction`，没有成功 `data`。`resume_product_detail` 是保留的历史名称，也恢复搜索、逐规格及评论任务；保持同一进程、同一工具实例和原标签页。人工等待默认在**任务创建起 10 分钟**过期，恢复不延长原 `expiresAt`。`sessionId` 只在进程内存，进程重启后不能恢复；磁盘登录资料只帮助下次登录。

同一平台一次只有一个浏览器任务，人工等待也占用平台。同平台调用依次等待，不并发 `Promise.all`；其他平台可独立运行。正常成功和空结果执行 `lease.release()`（归还使用权），保留上下文及页面，闲置默认 120 秒后关闭；随后同平台任务可复用。受限、超时、取消、过期和显式关闭任务会关闭相应浏览器。资料目录有跨进程互斥锁：占用时明确报错，没有跨进程排队调度。

`close_browser_session` 关闭不用的待操作任务；`await tools.close()` 终止整个实例，关闭待操作和闲置浏览器，并等待活动调用清理，此后不能继续采集。MCP 进程收到退出信号或标准输入结束时也清理。JavaScript 的采集与恢复方法支持第二参数 `{signal}`，使用 `AbortSignal`（取消信号）取消；MCP 请求的取消信号传入同一机制。

初始 HTTP 401/403/405/429 映射为 `blocked`，其余 >=400 为 `unavailable`。终结状态没有成功数据或可恢复 `sessionId`。输入不合法、不支持链接、同平台占用、浏览器启动、解析、保存和清理异常会抛错；MCP 报告为 `isError:true`。平台限制出现后停止该任务；账号、密码和验证码只由用户在平台网页内输入。

## 6. 详情字段与直接接入

基础详情 `data` 的 `schemaVersion:2`、`kind:"product_detail"`。它仍不自动读取逐规格库存或苏宁评论正文，`selection.stockStatus:"not_read"` 与相应 `missingFields` 保持真实。新独立工具的结果按第 3.4、3.5 节读取，不回写已有详情和历史文件。早期历史文件可能没有 `selection/qualityIssues/sourceRole`，读取时按实际字段处理，不补造采集证据。

| 字段 | 类型与含义 |
| --- | --- |
| `platform/productId/productUrl/title/collectedAt` | 平台、编号、规范化链接、标题和该记录的 ISO 8601（国际时间格式）采集时间 |
| `sourceRole` | `retailer_product` 为电商记录，`manufacturer_specs` 为官网规格资料 |
| `price` | `{displayText,amount,currency,kind,min,max}`；`currency:"CNY"`；类型见下文 |
| `shopName/specifications` | 店铺名或 `null`；参数为 `[{name,value}]` 原文数组 |
| `options` | `[{name,values:[{text,selected}]}]`；`selected` 可为 `true/false/null` |
| `images/description` | 商品图片链接；描述为 `{text,images}`，仅有图片时文字仍可为 `null` |
| `reviews` | `{countText,tags,items:[{text,variantText}]}`；评价数量不等于读到正文 |
| `fieldSources/missingFields/warnings` | 实际字段来源、实际缺失项和语义限制 |
| `selection` | `priceScope:"current_product_page"`（价格仅适用于当前商品页）、选中选项 `selectedOptions:[{name,value}]`、`stockStatus:"not_read"`（未读取库存） |
| `qualityIssues` | `[{code,field,message,evidence}]`；保留质量冲突及原文证据，当前可检测标题与“人体工学：否”参数冲突 |

`price.kind` 为 `exact`（明确单价，用 `amount`）、`starting_at`（起价，用 `min`）、`range`（区间，用 `min/max`）或 `unknown`（含义未知，仅保留原文）；其余金额字段为 `null`。`null` 表示未知，不是零；`options:[]` 不代表只有一个规格；图片链接不代表完成 OCR（图片文字识别）。`qualityIssues:[]` 只表示当前规则未发现问题，不表示参数均经验证。商家参数冲突保留原文，不能用标题推测覆盖。

后端从 `src/agent-tools.mjs` 导入 `ShoppingAgentTools`。七个 JavaScript 方法为 `listSources()`、`searchProducts(args, options?)`、`getProductDetail(args, options?)`、`getProductVariants(args, options?)`、`getProductReviews(args, options?)`、`resumeProductDetail(args, options?)`、`closeSession(args)`。采集及恢复的 `options` 可含取消信号 `{signal}`。服务持有一个实例，串行执行同平台任务；用户完成操作后把原 `sessionId` 传给同一实例；应用退出时 `await tools.close()`。每次调用结束就关闭实例，会失去浏览器复用和人工恢复能力。

## 7. 正式样例与已验证证据

### 7.1 API v2 五工具基线验收

[工具层验收回执](evidence/tool-layer-v2-2026-11-29.json) 对应本地原始文件 `data/verification/tool-layer-v2-2026-11-28T16-08-59-356Z.json`。验收发生于 UTC（协调世界时）2026-11-28 16:08:59–16:09:18，即北京时间 **2026-11-29 00:08:59–00:09:18**。便携副本保留当次数据与时间，不能当作以后调用的现价。

| 验收项 | 回执证明的结果 |
| --- | --- |
| 五工具协议 | 官方 MCP 客户端经 stdio 列出 5 个工具和输出结构，并执行来源、搜索和详情 |
| 综合搜索 | 前 3 页结合已见链接排除，共返回 90 件不同的搜索候选；未批量展开成 90 件完整详情 |
| 40–100 元、价格升序 | 第 1 页前 12 件中，11 个明确价格单调不减且在区间内；1 件优惠价含义不明，保留原文，数值为 `null` |
| 筛选末页 | 第 2/2 页返回 5 件，`hasNextPage:false`、`nextPage:null` |
| 价格降序 | 前 12 个明确价格单调不增 |
| 缓存与复用 | 9 次真实浏览器调用只新开 1 次；另 1 次缓存命中 `browserUsed:false`，采集时间不变 |
| 两个品类详情 | 鼠标 15 项参数、电热水壶 23 项参数；均为 `partial`，缺少评论正文，返回选中选项及未读库存标记 |

早期搜索研究统计的是另一轮请求中已加载的 90 张卡片，其中 1 条重复、共 89 个不同链接；本轮 MCP 验收结合排除列表和继续加载，实际返回 90 个不同候选。两者采集轮次与统计口径不同，应分别引用。

当前结构的可分发样例：

- [苏宁搜索 v3 第 1 页](examples/suning-search-v3-page-1.json)：搜索 `data` 对象，读取 `products/filters/pagination/deduplication`。
- [电热水壶详情 v2](examples/suning-detail-v2-kettle.json)：23 项参数，含 `selection/qualityIssues`。
- [鼠标详情 v2](examples/suning-detail-v2-mouse.json)：15 项参数，含 `selection/qualityIssues`。

这些样例是新增规格和评论工具之前的当次真实快照，不是新扩展接口或重新运行工具成功的回执。该轮基础详情只展开鼠标和电热水壶两件，分别取得 15、23 项参数。网站筛选可能按基础价匹配，而优惠展示价不同；范围检查只针对明确解析的数值价格。

### 7.2 保留的历史样例

[三商品历史样例](examples/suning-wireless-mouse-3-products.json) 保持原文件不变。按 `products[i].detail` 读取：雷柏 1620、罗技 M220、联想小新 M3 的历史价为 45/79/69 元，参数数为 15/17/15；采集于北京时间 2026-11-28 晚间。组合包只展开历史搜索中的 3 件，不是 12 件完整详情。

组合包含 `searchSnapshot/products/detail/detailOrigin/detailFile/documentationCopy` 等组装字段。`assembledAt` 是组装时间，各详情的 `collectedAt` 才是采集时间；`newly_collected` 仅指当次组装时补采，如今仍是历史数据。早期雷柏详情缺少 `sourceRole`，组合包顶层记录已核实的来源角色。该包未保存完整工具 `status`，不能把现在按缺失项作出的判断冒充当时回执。

[Apple Vision Pro 历史规格样例](examples/apple-vision-pro-specs.json) 是详情对象，含 16 组规格和脚注；价格、店铺和评论缺失。历史 MCP 回执见[苏宁 2026-11-28](evidence/mcp-suning-2026-11-28.json)与 [Apple 2026-11-28](evidence/mcp-apple-2026-11-28.json)，验证的是当时旧版调用，不是 API v2 新验收。旧报告的“29 项测试通过”也是历史运行记录，当前本地检查以实际命令输出为准。

### 7.3 七工具扩展真实验收

[扩展工具正式回执](evidence/extended-tools-2026-11-29.json)记录官方 MCP 客户端通过 stdio 调用当前服务的结果，`status:"verified"`。时间为 UTC 2026-11-28 17:06:06–17:07:23，即北京时间 **2026-11-29 01:06:06–01:07:23**；这轮真实采集与第 7.1 节五工具基线分开保存。

| 验收项 | 当次结果与边界 |
| --- | --- |
| 当前协议 | 列出 7 个工具，`apiVersion:2`；新增数据分别为逐规格和评论 `schemaVersion:1` |
| 鼠标逐规格 | 初始页 8 个不同选项全部返回，实际访问 6 个页面：4 个有货、2 个地区暂不售、2 个已下架 |
| 水壶逐规格 | 初始页 15 个不同选项全部返回，实际访问 14 个页面：14 个有货、1 个地区暂不售 |
| 覆盖与地区 | 两者 `coverage.truncated:false`，均只覆盖 `initial_page_options`；原地区“浙江杭州上城区全区”，下架页地区为 `null`，未推测库存数量 |
| 鼠标当前商品评论 | 第 1、2 页各 10 条，合计 20 个不同评价编号，全部 `textComplete:true`；页面该范围总数为 192 |
| 鼠标关联系列评论 | 首页 10 条，包含其他型号及 1 条追评；页面该范围总数为 10,810，不能归为目标 SKU 的总数 |
| 水壶当前商品评论 | 首页 10 条，页面总数为 227；首条正文 289 个字符 |
| 复用与缓存 | 6 次真实浏览器调用只新开 1 次；另 1 次评论缓存命中不访问网站，保留原 `collectedAt` |

`coverage.returned` 包含未访问、只有页面明确地区限制的选项；`coverage.visited` 只计实际读页条目，因此两种计数不同。鼠标的两个下架条目是实际访问后确认的下架状态，不是把灰色选项或无货推断成下架。

六份便携样例均为对应工具的 `data` 对象：

- [鼠标逐规格 v1](examples/suning-variants-v1-mouse.json)：8 个初始选项，保留有货、地区限制和下架区别。
- [水壶逐规格 v1](examples/suning-variants-v1-kettle.json)：15 个初始选项，同一地区的页面可售状态。
- [鼠标当前商品评论第 1 页](examples/suning-reviews-v1-mouse-page-1.json)：`scope:"current_product"`，10 条正文。
- [鼠标当前商品评论第 2 页](examples/suning-reviews-v1-mouse-page-2.json)：与第 1 页合计 20 个不同评价编号。
- [鼠标关联系列评论首页](examples/suning-reviews-v1-mouse-cluster.json)：`scope:"cluster_all"`，保留其他型号编号和可见追评。
- [水壶当前商品评论首页](examples/suning-reviews-v1-kettle-page-1.json)：10 条正文，含 289 字符的首条长评。

该回执没有穷尽 192、227 或 10,810 条历史评价，也没有验证其他地区或剩余库存件数。正文完整性只说明此次页面已适配节点的读取情况；平台已有的屏蔽与替换仍保持原样。样例中的价格、可售状态、计数和评论均为当次快照，后续以实时工具结果为准。

## 8. 命令、验证与维护入口

### 8.1 命令使用

API v2 苏宁搜索命令采用工具的同一契约：

```powershell
npm run search -- --query "无线鼠标" --page 2 --limit 30 --sort price_asc --min-price 40 --max-price 100 --cache-mode refresh
```

支持 `--query/--page/--limit/--sort/--min-price/--max-price/--cache-mode`；`--exclude-url` 可重复传入完整苏宁链接。搜索 CLI 默认 `limit:12`、`cacheMode:"refresh"`，MCP/JavaScript 默认 `limit:6`、`cacheMode:"prefer_cache"`；两种入口都支持显式指定模式。`npm run collect:suning -- ...` 指向同一搜索入口，具备分页能力；`npm run collect:jd` 仍是旧式人工验证命令，不是已验证来源。旧的 `npm run collect -- ...` 仍调用原采集脚本，不具备本节新工具层的分页与缓存契约。

`npm run detail -- --url "<已支持商品链接>"` 为单件详情 CLI，默认 `cacheMode:"refresh"`，支持 `--cache-mode prefer_cache` 或 `--cache-mode only_cache`。搜索及详情 CLI 的 `--timeout-seconds` 默认为 600，可设 15–1800 秒，同时设置外层人工等待上限和此次会话有效期；它不等于单次浏览器操作的 `timeoutMs`，单次操作仍默认 60 秒。MCP/JavaScript 默认人工会话有效期仍为任务创建起 10 分钟。独立登录使用 `npm run browser:login -- --platform taobao`，登录不保证解除访问限制。

### 8.2 先复用证据，再按需验证

本地检查与测试不访问电商；浏览器测试用本地响应页面，需要安装 Chrome：

```powershell
npm run check
npm test
```

2026-11-29 当前七工具版本的 `npm run check` 通过，`npm test` 共 100 项全部通过（0 项失败），包括逐规格地区、未知库存与下架、评论范围与异步分页、正文完整性、MCP 输入输出、缓存和任务清理等回归。模拟页面只证明本地逻辑，网站能力以真实回执为准。

新增逐规格和评论之前，五工具基线曾通过语法检查和 67 项测试，覆盖搜索请求与 DOM 条件、分页与排除去重、缓存模式与时间、价格与输出契约、登录恢复、超时取消、过期、浏览器复用、跨进程目录锁及退出清理。67 是历史运行数字；当前总数以实际命令输出为准。

任务需要确认网站当前可用性时，再运行真实联网验收：

```powershell
npm run verify:tools
```

此命令通过官方 MCP 客户端执行第 7.1 节对应的分页、筛选、缓存与多品类详情验收，在 `data/verification/` 保存新回执；受限或验收不符会失败，不能替换为模拟成功。`npm run verify:agent` 保留为较小的搜索后单件详情验证入口，不代表完整推荐 Agent，也不等于多页工具层验收。

逐规格与评论的真实工具层联调另运行：

```powershell
npm run verify:extended
```

该命令检查新增两个工具、逐规格地区与覆盖范围、评论范围和分页等行为，保存新回执至 `data/verification/`。本轮已通过的便携回执与六份样例见第 7.3 节；后续运行是否通过仍以该次新回执为准。第 7.1 节的五工具历史回执没有验证这两个新增接口。

### 8.3 文件职责

| 文件 | 接手时查什么 |
| --- | --- |
| [src/contracts.mjs](../src/contracts.mjs) | 输入输出版本、字段与交叉约束 |
| [src/extended-contracts.mjs](../src/extended-contracts.mjs) | 逐规格与评论的严格输入、输出及范围一致性 |
| [src/agent-tools.mjs](../src/agent-tools.mjs) | 缓存调度、任务状态、读取、保存和清理 |
| [src/mcp-server.mjs](../src/mcp-server.mjs) | 七工具、输出校验、协议封装和进程退出 |
| [src/browser-pool.mjs](../src/browser-pool.mjs) / [src/browser.mjs](../src/browser.mjs) | 归还复用、闲置关闭、专用资料和跨进程互斥 |
| [src/snapshot-cache.mjs](../src/snapshot-cache.mjs) | 快照、过期标记、磁盘与进程协调 |
| [src/suning.mjs](../src/suning.mjs) | 真实搜索参数、已应用条件和卡片读取 |
| [src/suning-variants.mjs](../src/suning-variants.mjs) / [src/suning-reviews.mjs](../src/suning-reviews.mjs) | 初始 SKU 的逐规格状态、同地区核对及分页评论正文 |
| [src/details/](../src/details/) / [src/product-detail.mjs](../src/product-detail.mjs) | 详情模板、价格语义和缺失字段 |
| [src/sources.mjs](../src/sources.mjs) | 来源能力和商品 URL 白名单 |
| [test/](../test/) / [docs/evidence/](evidence/) | 本地回归测试和可移交真实证据 |

`data/`、`tmp/` 和浏览器资料被 Git 忽略，其他工作目录不能假定它们存在；正式移交用 `docs/examples/` 和 `docs/evidence/`。扩展来源或品类模板时先验证真实页面，再修改适配器、来源声明和本报告。多人隔离、OCR、历史价格、全部历史评价的穷尽性和购买操作仍需单独验证。
