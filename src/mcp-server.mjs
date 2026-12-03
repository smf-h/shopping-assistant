import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ShoppingAgentTools } from './agent-tools.mjs';
import { SearchInputSchema, DetailInputSchema, SessionInputSchema, ToolResultSchema, SourcesOutputSchema, VariantsInputSchema, ReviewsInputSchema } from './contracts.mjs';
import { PresentProductsInputSchema, PresentProductsOutputSchema, PresentComparisonInputSchema, PresentComparisonOutputSchema } from './presentations.mjs';

function result(value, schema = ToolResultSchema) {
  value = schema.parse(value);
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
}

export function createShoppingMcpServer(tools = new ShoppingAgentTools()) {
  const server = new McpServer({ name: 'shopping-assistant-products', version: '2.2.0' });

  server.registerTool('list_sources', {
    title: '查看商品来源能力',
    description: '列出实际支持、待验证或受限的平台及字段能力。先查看此结果再决定使用哪个来源。',
    inputSchema: {},
    outputSchema: SourcesOutputSchema,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => result(tools.listSources(), SourcesOutputSchema));

  server.registerTool('search_products', {
    title: '搜索真实商品',
    description: '搜索苏宁真实商品：page为1起始页码，limit为每次返回数（最多30），sort支持综合及价格升降序，minPrice/maxPrice为平台价格筛选。excludeProductUrls可排除已见商品链接。默认prefer_cache，refresh重新采集，only_cache只读历史缓存。结果含实际分页、条件、缓存年龄与来源；展示优惠价可能与平台筛选口径不同。结果是候选而非已核实事实：断言列表未返回的属性前，先读取商品详情。',
    inputSchema: SearchInputSchema,
    outputSchema: ToolResultSchema,
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (args, extra) => result(await tools.searchProducts(args, { signal: extra.signal })));

  server.registerTool('present_products', {
    title: '展示商品卡片',
    description: '按本次工具会话已取得的商品引用展示卡片。productId 只能逐字使用 search_products 或 get_product_detail 返回的完整商品链接，或唯一商品编号；同编号多店报价须用链接区分。价格、图片和商品链接由服务端回填，未知或重复引用会整体拒绝展示。reason 为一句推荐理由，不复述价格。',
    inputSchema: PresentProductsInputSchema,
    outputSchema: PresentProductsOutputSchema,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (args) => result(tools.presentProducts(args), PresentProductsOutputSchema));

  server.registerTool('present_comparison', {
    title: '展示入围款对比',
    description: '展示 2–4 个入围款的对比视图。entries.productId 规则同 present_products；dimensions 是实际需求对应的比较维度名称，服务端从各商品规格回填，未读到的列返回未知。只允许引用本次会话已经取得的商品。',
    inputSchema: PresentComparisonInputSchema,
    outputSchema: PresentComparisonOutputSchema,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (args) => result(tools.presentComparison(args), PresentComparisonOutputSchema));

  server.registerTool('get_product_detail', {
    title: '读取商品详情',
    description: '读取已支持来源的真实商品详情和当前页规格、价格依据。默认prefer_cache并标注缓存年龄；要本次重新访问使用refresh。partial仍包含有效数据。登录或验证返回sessionId及expiresAt，用户完成后在同一进程恢复。',
    inputSchema: DetailInputSchema,
    outputSchema: ToolResultSchema,
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (args, extra) => result(await tools.getProductDetail(args, { signal: extra.signal })));

  server.registerTool('resume_product_detail', {
    title: '继续读取人工操作后的商品页',
    description: '用户已在打开的浏览器完成登录或验证后，继续同一搜索、详情、规格或评论任务。sessionId仅在同一进程有效，恢复不延长有效期。',
    inputSchema: SessionInputSchema,
    outputSchema: ToolResultSchema,
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (args, extra) => result(await tools.resumeProductDetail(args, { signal: extra.signal })));

  server.registerTool('get_product_variants', {
    title: '读取苏宁逐规格可售状态',
    description: '读取原商品页实际列出的SKU选项，逐个切换核对价格、配送地区和有货/无货/本地区暂不销售原文。limit默认10、最大30，只覆盖初始页选项，不推测全部规格组合。库存数量未知；仅实时读取、不缓存。同一平台串行调用。',
    inputSchema: VariantsInputSchema,
    outputSchema: ToolResultSchema,
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (args, extra) => result(await tools.getProductVariants(args, { signal: extra.signal })));

  server.registerTool('get_product_reviews', {
    title: '分页读取苏宁评论正文',
    description: '读取评价区指定页的逐条正文及可见追评。scope默认current_product（只看当前商品），cluster_all会包含系列其他型号且逐条保留商品编号。page从1开始，limit默认20、最大20，站点实际页大小以返回为准。默认refresh，可显式选择prefer_cache或only_cache。保留文本完整性和分页信息，不能把一页样本当作全部历史评论。',
    inputSchema: ReviewsInputSchema,
    outputSchema: ToolResultSchema,
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (args, extra) => result(await tools.getProductReviews(args, { signal: extra.signal })));

  server.registerTool('close_browser_session', {
    title: '关闭待操作浏览器会话',
    description: '释放不再需要的人工登录浏览器会话。登录状态仍按项目的独立浏览器目录保存。',
    inputSchema: SessionInputSchema,
    outputSchema: ToolResultSchema,
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async (args) => result(await tools.closeSession(args)));

  return server;
}

export async function startStdioServer(tools = new ShoppingAgentTools()) {
  const server = createShoppingMcpServer(tools);
  const transport = new StdioServerTransport();
  let closing;
  function reportError(error) {
    process.exitCode = 1;
    process.stderr.write(`${error.stack || error.message || String(error)}\n`);
  }
  function onShutdown() {
    void shutdown().catch(reportError);
  }
  function shutdown() {
    if (!closing) {
      closing = (async () => {
        try {
          await tools.close();
        } finally {
          await server.close();
          process.removeListener('SIGINT', onShutdown);
          process.removeListener('SIGTERM', onShutdown);
          process.stdin.removeListener('end', onShutdown);
          process.stdin.removeListener('close', onShutdown);
        }
      })();
    }
    return closing;
  }
  server.server.onclose = onShutdown;
  process.once('SIGINT', onShutdown);
  process.once('SIGTERM', onShutdown);
  // SDK 的 stdio 传输不自行监听 EOF，需在客户端断开时主动释放浏览器。
  process.stdin.once('end', onShutdown);
  process.stdin.once('close', onShutdown);
  try {
    await server.connect(transport);
  } catch (error) {
    await shutdown();
    throw error;
  }
  return { server, shutdown };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await startStdioServer();
}
