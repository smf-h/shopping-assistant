# Apple 中国官网：官方技术规格来源实测

实测日期：2026 年 11 月 28 日。本轮仅访问官网主页和一个由主页真实链接发现的技术规格页，没有扩展其他产品、登录账户或进入购买流程。

## 真实入口与结果

1. 在[Apple 中国官网主页](https://www.apple.com.cn/)的实际导航 DOM（页面结构）中发现 `https://www.apple.com.cn/apple-vision-pro/specs/`。
2. 打开该[Apple Vision Pro 技术规格页](https://www.apple.com.cn/apple-vision-pro/specs/)，真实可见 Chrome 在独立 `.playwright/apple-profile/` 中无需登录即可读取完整技术资料，本次没有遇到限流或验证。
3. 实现 `src/details/apple.mjs` 后，在这个真实页面实际运行 `prepare(page)` 与 `page.evaluate(readDetail)`，输出 **16 组结构化规格**、主产品图、技术资料全文以及官方脚注与测试条件。

本轮页面适配器原始输出保存于 `tmp/apple-research/vision-pro-specs.json`。该临时证据目录不入 Git；主线可以通过新的 CLI（命令行）进程复测后记录可重复调用结果。

页面原文示例：

| 规格组 | 实际提取的官网原文 |
| --- | --- |
| 容量 | 256GB、512GB、1TB |
| 芯片 | Apple M5 芯片、Apple R1 芯片，以及页面列出的 CPU/GPU/内存等说明 |
| 电池 | 常规使用最长可达 2.5 小时，视频播放最长可达 3 小时，可在充电时使用 |
| 设备重量 | 750–800 克；重量包含遮光罩和双圈编织头带，并可能因配置不同而有所差异；单独电池重量 353 克 |

续航原文必须和官方脚注一起使用。适配器保留了页面描述的测试设备、测试内容和“实际结果可能有所不同”等限制条件，不能只拿“最长 2.5 小时”当作任意使用场景的保证。

## 页面定位与输出边界

| 字段 | 实际来源 |
| --- | --- |
| 页面标题 | `main .section-techspecs h1` |
| 就绪标记 | `main .section-techspecs .section-capacity .techspecs-rowheader`，可见的容量分组标题 |
| 结构化规格 | `.section-techspecs .techspecs-row` 的直接子元素 `.techspecs-rowheader` 与 `.techspecs-column` |
| 产品主图 | `main .section-techspecs #specs-hero-1 img[src]` |
| 原文与限制条件 | `main .section-techspecs` 正文以及 `.ac-gf-sosumi` 官方脚注 |
| 其他资料图片 | 技术规格区域 `picture` 中的实际 HTTP/HTTPS 图片 URL，过滤 data 占位图 |

分组标题上用于引用脚注的数字不混入参数名；官方脚注正文则完整保留在 `descriptionText` 中。没有按页面标题猜测规格，没有进行 OCR（图片文字识别）或视觉模型识别。

另已使用完全本地的浏览器 DOM 测试验证段落、列表和强调标题之间不会粘连；该测试由本地路由直接提供页面，不再次访问 Apple 网站。测试同时检查产品家族 ID、原文标题、脚注条件和空报价。

此来源是 **制造商官方技术资料**，不是电商交易页面。适配器的 `priceText`、`shopName` 均保持 `null`，`options` 和 `reviews` 保持空数组：

- 没有在该页取得售价、库存、商家规格选择器或用户评价。
- 官网列出的容量是机型规格资料，不代表某个商家的当前可售 SKU（具体商品规格）。
- `productId` 从实际 URL 取得 `apple-vision-pro`，它只是产品家族标识，不是具体芯片代际或商家 SKU。
- 本轮原文包含 M5 芯片。官网未来可能更新，商家也可能售卖不同代际；Agent 合并官网规格与商家报价前必须核对确切型号、代际和配置。
- 当前只验证 `/apple-vision-pro/specs/` 这一个模板，适配器会拒绝其他 Apple 路径，不能声称 Apple 全站均已支持。

## 对购物 Agent 的用途

适合回答该已验证机型的重量、续航条件、连接、显示与芯片等参数问题，作为商家参数的官方核对来源。要回答“在哪买更便宜”，还需要独立且型号匹配的真实商家报价；不能把官网技术资料充当跨平台比价结果。

调研浏览器已关闭，以释放 `apple-profile` 给主线复测。后续站点持续可用性仍以实际调用为准。

主线已用新的MCP服务进程和官方客户端复测成功，返回16组参数、原文和脚注，价格保持缺失。命令为 `npm run verify:agent -- --url "https://www.apple.com.cn/apple-vision-pro/specs/"`。验证记录保存在 `data/verification/agent-2026-11-28T12-43-26-783Z.json`。
