import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ShoppingAgentTools } from './agent-tools.mjs';
import { SearchInputSchema, DetailInputSchema, SessionInputSchema, ToolResultSchema, SourcesOutputSchema } from './contracts.mjs';

function result(value, schema = ToolResultSchema) {
  value = schema.parse(value);
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
}

export function createShoppingMcpServer(tools = new ShoppingAgentTools()) {
  const server = new McpServer({ name: 'shopping-assistant-products', version: '2.0.0' });

  server.registerTool('list_sources', {
    title: '查看商品来源能力',
    description: '列出实际支持、待验证或受限的平台及字段能力。先查看此结果再决定使用哪个来源。',
    inputSchema: {},
    outputSchema: SourcesOutputSchema,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => result(tools.listSources(), SourcesOutputSchema));

  server.registerTool('search_products', {
    title: '搜索真实商品',
    description: '搜索苏宁真实商品：page为1起始页码，limit为每次返回数（最多30），sort支持综合及价格升降序，minPrice/maxPrice为平台价格筛选。excludeProductUrls可排除已见商品链接。默认prefer_cache，refresh重新采集，only_cache只读历史缓存。结果含实际分页、条件、缓存年龄与来源；展示优惠价可能与平台筛选口径不同。',
    inputSchema: SearchInputSchema,
    outputSchema: ToolResultSchema,
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (args, extra) => result(await tools.searchProducts(args, { signal: extra.signal })));

  server.registerTool('get_product_detail', {
    title: '读取商品详情',
    description: '读取已支持来源的真实商品详情和当前页规格、价格依据。默认prefer_cache并标注缓存年龄；要本次重新访问使用refresh。partial仍包含有效数据。登录或验证返回sessionId及expiresAt，用户完成后在同一进程恢复。',
    inputSchema: DetailInputSchema,
    outputSchema: ToolResultSchema,
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (args, extra) => result(await tools.getProductDetail(args, { signal: extra.signal })));

  server.registerTool('resume_product_detail', {
    title: '继续读取人工操作后的商品页',
    description: '用户已在打开的浏览器完成登录或验证后，继续读取同一会话。不能代替用户完成验证，也不能声称登录后一定可访问。',
    inputSchema: SessionInputSchema,
    outputSchema: ToolResultSchema,
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (args, extra) => result(await tools.resumeProductDetail(args, { signal: extra.signal })));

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
