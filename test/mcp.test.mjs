import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createShoppingMcpServer } from '../src/mcp-server.mjs';

const toolNames = ['close_browser_session', 'get_product_detail', 'get_product_reviews', 'get_product_variants', 'list_sources', 'resume_product_detail', 'search_products'];

test('官方 MCP 客户端通过 stdio 列出工具、读取来源，并拒绝非法商品 URL', { timeout: 15_000 }, async () => {
  const client = new Client({ name: 'shopping-assistant-test', version: '1.0.0' }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/mcp-server.mjs', import.meta.url))],
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    stderr: 'pipe',
  });
  let stderr = '';
  const protocolErrors = [];
  transport.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  client.onerror = (error) => { protocolErrors.push(error.message); };
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), toolNames);
    const search = listed.tools.find((tool) => tool.name === 'search_products');
    assert.equal(search.inputSchema.properties.platform.const, 'suning');
    assert.equal(search.inputSchema.properties.limit.maximum, 30);
    assert.equal(search.inputSchema.properties.page.maximum, 100);
    assert.ok(search.outputSchema.properties.status);

    const sources = await client.callTool({ name: 'list_sources', arguments: {} });
    assert.notEqual(sources.isError, true);
    assert.ok(sources.structuredContent && typeof sources.structuredContent === 'object');
    assert.deepEqual(JSON.parse(sources.content[0].text), sources.structuredContent);

    for (const url of ['not-a-url', 'file:///C:/private.txt', 'javascript:alert(1)', 'https://example.com/item/123']) {
      const invalid = await client.callTool({ name: 'get_product_detail', arguments: { url } });
      assert.equal(invalid.isError, true);
      assert.ok(invalid.content[0].text.length > 0);
    }
    assert.deepEqual(protocolErrors, [], 'stdout 只能输出 MCP 协议内容');
    assert.equal(stderr, '', stderr);
  } finally {
    await client.close();
  }
});

test('输入校验在执行工具前失败，不触发商品服务或启动浏览器', async () => {
  let browserCalls = 0;
  const tools = {
    listSources: () => ({ sources: [] }),
    getProductDetail: async () => { browserCalls += 1; return { status: 'unexpected' }; },
    searchProducts: async () => { browserCalls += 1; return { status: 'unexpected' }; },
  };
  const server = createShoppingMcpServer(tools);
  const client = new Client({ name: 'schema-test', version: '1.0.0' }, { capabilities: {} });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const invalid = [
      { name: 'get_product_detail', arguments: { url: 'file:///C:/private.txt' } },
      { name: 'search_products', arguments: { query: '   ' } },
      { name: 'search_products', arguments: { query: '鼠标', platform: 'jd' } },
      { name: 'search_products', arguments: { query: '鼠标', limit: 31 } },
      { name: 'search_products', arguments: { query: '鼠标', minPrice: 100, maxPrice: 20 } },
      { name: 'get_product_variants', arguments: { url: 'https://www.apple.com.cn/apple-vision-pro/specs/' } },
      { name: 'get_product_reviews', arguments: { url: 'https://product.suning.com/0000000000/123.html', page: 0 } },
    ];
    for (const input of invalid) assert.equal((await client.callTool(input)).isError, true);
    assert.equal(browserCalls, 0);
    const invalidOutput = await client.callTool({ name: 'search_products', arguments: { query: '鼠标', limit: 2 } });
    assert.equal(invalidOutput.isError, true, '工具实现返回不符合声明的结构时必须报错');
    assert.equal(browserCalls, 1, '有效输入确实到达处理器，输出错误没有被伪装成成功');
  } finally {
    await client.close();
    await server.close();
  }
});
