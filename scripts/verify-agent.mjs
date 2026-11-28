import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'shopping-assistant-live-verifier', version: '1.0.0' });
const transport = new StdioClientTransport({ command: process.execPath,
  args: [fileURLToPath(new URL('../src/mcp-server.mjs', import.meta.url))], stderr: 'inherit' });
async function call(name, args) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
  if (result.isError) throw new Error(result.content[0].text);
  return result.structuredContent;
}
const { values } = parseArgs({ options: { url: { type: 'string' } } });
try {
  await client.connect(transport);
  const listed = await client.listTools();
  let search;
  if (!values.url) {
    search = await call('search_products', { query: '无线鼠标', platform: 'suning', limit: 2, cacheMode: 'refresh' });
    assert.equal(search.status, 'ok', JSON.stringify(search));
  }
  const productUrl = values.url || search.data.products[0].productUrl;
  let detail = await call('get_product_detail', { url: productUrl, cacheMode: 'refresh' });
  // 只继续检查已有页面的渲染状态，不刷新、不重试被限制的访问。
  const deadline = Date.now() + 45_000;
  while (detail.status === 'not_ready' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    detail = await call('resume_product_detail', { sessionId: detail.sessionId });
  }
  assert.ok(['ok', 'partial'].includes(detail.status), JSON.stringify(detail));
  assert.ok(detail.data.specifications.length > 0, '详情必须实际包含参数，不能只返回列表字段');
  assert.equal(detail.data.productUrl, productUrl);
  const receipt = { verifiedAt: new Date().toISOString(), protocol: 'MCP stdio',
    tools: listed.tools.map((tool) => tool.name), searchResult: search?.savedPath || null,
    detailResult: detail.savedPath, summary: { title: detail.data.title, price: detail.data.price,
      specifications: detail.data.specifications, options: detail.data.options, missingFields: detail.data.missingFields } };
  const directory = fileURLToPath(new URL('../data/verification/', import.meta.url));
  await mkdir(directory, { recursive: true });
  const outputPath = path.join(directory, `agent-${receipt.verifiedAt.replace(/[:.]/g, '-')}.json`);
  await writeFile(outputPath, JSON.stringify(receipt, null, 2), 'utf8');
  console.log(JSON.stringify({ status: 'verified', toolCount: listed.tools.length,
    searched: search?.data.products.length || 0, parameterCount: detail.data.specifications.length,
    detailResult: detail.savedPath, receipt: outputPath }, null, 2));
} finally { await client.close(); }
