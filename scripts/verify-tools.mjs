import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolResultSchema, SourcesOutputSchema } from '../src/contracts.mjs';

// 明确的联网验收入口，不属于 npm test；每个平台任务按顺序执行。
const client = new Client({ name: 'shopping-tools-live-acceptance', version: '2.0.0' });
const transport = new StdioClientTransport({ command: process.execPath,
  args: [fileURLToPath(new URL('../src/mcp-server.mjs', import.meta.url))], stderr: 'inherit' });
const calls = [];
const startedAt = new Date().toISOString();
const receipt = { status: 'running', startedAt, protocol: 'MCP stdio', apiVersion: 2,
  note: '真实浏览器验收；不是产品Agent流程，也未调用大模型。', calls };

function pricesAreSorted(products, direction) {
  const prices = products.map((product) => product.price).filter((price) => price !== null);
  return { checkedCount: prices.length, sorted: prices.every((price, index) => !index || (direction === 'asc' ? price >= prices[index - 1] : price <= prices[index - 1])) };
}
async function call(name, args = {}) {
  const { excludeProductUrls, ...preview } = args;
  if (excludeProductUrls) preview.excludeSeenCount = excludeProductUrls.length;
  console.log('验收调用：' + name + ' ' + JSON.stringify(preview));
  const rpc = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
  if (rpc.isError) throw new Error(rpc.content.map((item) => item.text || '').join('\n'));
  const result = (name === 'list_sources' ? SourcesOutputSchema : ToolResultSchema).parse(rpc.structuredContent);
  const entry = { tool: name, arguments: args, status: result.status || 'sources', cache: result.cache, runtime: result.runtime, savedPath: result.savedPath };
  if (result.data?.schemaVersion === 3) Object.assign(entry, { query: result.data.query, filters: result.data.filters,
    pagination: result.data.pagination, deduplication: result.data.deduplication, warnings: result.data.warnings,
    products: result.data.products.map((product) => ({ title: product.title, price: product.price, priceText: product.priceText, productUrl: product.productUrl })) });
  if (result.data?.kind === 'product_detail') Object.assign(entry, { title: result.data.title, productUrl: result.data.productUrl,
    parameterCount: result.data.specifications.length, selection: result.data.selection, qualityIssues: result.data.qualityIssues,
    missingFields: result.data.missingFields, collectedAt: result.data.collectedAt });
  calls.push(entry);
  if (name !== 'list_sources') assert.ok(['ok', 'partial'].includes(result.status), JSON.stringify(result));
  return result;
}

try {
  await client.connect(transport);
  const tools = await client.listTools();
  assert.equal(tools.tools.length, 7);
  assert.ok(tools.tools.every((tool) => tool.outputSchema));
  await call('list_sources');

  const seen = new Set();
  let first;
  for (let page = 1; page <= 3; page += 1) {
    const result = await call('search_products', { query: '无线鼠标', page, limit: 30,
      excludeProductUrls: [...seen], cacheMode: 'refresh' });
    assert.equal(result.data.pagination.page, page);
    if (!first) first = result;
    for (const product of result.data.products) {
      assert.ok(!seen.has(product.productUrl), '排除已见链接后不能重复返回相同店铺商品');
      seen.add(product.productUrl);
    }
  }
  assert.ok(seen.size >= 60, '三页应取得足够真实且不同的候选');
  const ascending = await call('search_products', { query: '无线鼠标', page: 1, limit: 12,
    sort: 'price_asc', minPrice: 40, maxPrice: 100, cacheMode: 'refresh' });
  receipt.ascending = pricesAreSorted(ascending.data.products, 'asc');
  receipt.priceRange = { minPrice: 40, maxPrice: 100,
    outsideDisplayedRange: ascending.data.products.filter((product) => product.price !== null && (product.price < 40 || product.price > 100)).length,
    unknownPrices: ascending.data.products.filter((product) => product.price === null).length };
  assert.ok(receipt.ascending.checkedCount >= 2, '升序验收至少需要两个明确数值价格');
  assert.equal(receipt.ascending.sorted, true, '本次已解析的展示价格应单调不减');
  assert.equal(receipt.priceRange.outsideDisplayedRange, 0, '本次已解析的展示价格超出验收区间，需检查平台筛选口径');
  const lastPage = ascending.data.pagination.totalPages;
  if (lastPage !== null && lastPage > 1 && lastPage <= 100) {
    const last = await call('search_products', { query: '无线鼠标', page: lastPage, limit: 12,
      sort: 'price_asc', minPrice: 40, maxPrice: 100, cacheMode: 'refresh' });
    assert.equal(last.data.pagination.hasNextPage, false);
    assert.equal(last.data.pagination.nextPage, null);
  }
  const descending = await call('search_products', { query: '无线鼠标', limit: 12, sort: 'price_desc', cacheMode: 'refresh' });
  receipt.descending = pricesAreSorted(descending.data.products, 'desc');
  assert.ok(receipt.descending.checkedCount >= 2, '降序验收至少需要两个明确数值价格');
  assert.equal(receipt.descending.sorted, true, '本次已解析的展示价格应单调不增');

  const cached = await call('search_products', { query: '无线鼠标', page: 1, limit: 30, cacheMode: 'prefer_cache' });
  assert.equal(cached.cache.hit, true);
  assert.equal(cached.runtime.browserUsed, false);
  assert.equal(cached.data.collectedAt, first.data.collectedAt);
  const mouse = await call('get_product_detail', { url: first.data.products[0].productUrl, cacheMode: 'refresh' });
  assert.ok(mouse.data.specifications.length > 0);

  const kettle = await call('search_products', { query: '电热水壶', limit: 1, cacheMode: 'refresh' });
  assert.ok(kettle.data.products.length);
  const kettleDetail = await call('get_product_detail', { url: kettle.data.products[0].productUrl, cacheMode: 'refresh' });
  assert.ok(kettleDetail.data.specifications.length > 0, '另一个品类模板必须实际读到参数');

  const runtimeCalls = calls.filter((entry) => entry.runtime?.browserUsed);
  assert.equal(runtimeCalls.filter((entry) => !entry.runtime.browserReused).length, 1, '同进程苏宁任务应只新开一次浏览器');
  receipt.summary = { uniqueCandidatesFromThreePages: seen.size, toolCount: tools.tools.length,
    liveBrowserCalls: runtimeCalls.length, newBrowserCount: 1, cachedCalls: calls.filter((entry) => entry.cache?.hit).length,
    detailParameters: [mouse.data.specifications.length, kettleDetail.data.specifications.length] };
  receipt.status = 'verified';
  console.log(JSON.stringify(receipt.summary, null, 2));
} catch (error) {
  receipt.status = 'failed';
  receipt.error = error.message;
  throw error;
} finally {
  await client.close();
  receipt.finishedAt = new Date().toISOString();
  const directory = fileURLToPath(new URL('../data/verification/', import.meta.url));
  await mkdir(directory, { recursive: true });
  const output = path.join(directory, 'tool-layer-v2-' + startedAt.replace(/[:.]/g, '-') + '.json');
  await writeFile(output, JSON.stringify(receipt, null, 2), 'utf8');
  console.log('真实验收记录：' + output);
}
