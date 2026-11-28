import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolResultSchema } from '../src/contracts.mjs';

// 显式联网：验证逐规格、当前商品评论翻页及聚类范围，不执行购买操作。
const client = new Client({ name: 'shopping-extended-live-acceptance', version: '2.1.0' });
const transport = new StdioClientTransport({ command: process.execPath,
  args: [fileURLToPath(new URL('../src/mcp-server.mjs', import.meta.url))], stderr: 'inherit' });
const startedAt = new Date().toISOString();
const receipt = { status: 'running', startedAt, protocol: 'MCP stdio', apiVersion: 2, calls: [],
  note: '逐规格地区可售状态和逐页评论正文验收；库存数量未知，未声称穷尽历史评价。' };
const examples = {};
const mouseUrl = 'https://product.suning.com/0000000000/10809171724.html';
const kettleUrl = 'https://product.suning.com/0000000000/12439901869.html';

async function call(name, args) {
  console.log('验收调用：' + name + ' ' + JSON.stringify(args));
  const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 150_000 });
  if (response.isError) {
    const error = response.content.map((item) => item.text || '').join('\n');
    receipt.calls.push({ tool: name, arguments: args, isError: true, error });
    throw new Error(error);
  }
  const result = ToolResultSchema.parse(response.structuredContent);
  const entry = { tool: name, arguments: args, status: result.status, cache: result.cache, runtime: result.runtime,
    data: result.data, message: result.message };
  receipt.calls.push(entry);
  assert.ok(['ok', 'partial'].includes(result.status), JSON.stringify(result));
  return result;
}

try {
  await client.connect(transport);
  const listed = await client.listTools();
  assert.equal(listed.tools.length, 7);
  assert.ok(listed.tools.every((tool) => tool.outputSchema));

  for (const [name, url] of [['mouse', mouseUrl], ['kettle', kettleUrl]]) {
    const result = await call('get_product_variants', { url, limit: 30, timeoutMs: 120_000 });
    assert.equal(result.cache.enabled, false);
    assert.equal(result.runtime.browserUsed, true);
    assert.ok(result.data.coverage.visited >= 2, '必须实际访问至少两个SKU');
    assert.equal(result.data.coverage.truncated, false, '本轮样例要求遍历初始页所有已发现SKU');
    assert.ok(result.data.region);
    assert.ok(result.data.variants.some((item) => item.availability.status === 'in_stock'));
    assert.ok(result.data.variants.every((item) => item.availability.quantity === null));
    examples['suning-variants-v1-' + name] = result.data;
  }
  assert.ok(examples['suning-variants-v1-mouse'].variants.some((item) => item.availability.status === 'not_sold_in_region'));

  const first = await call('get_product_reviews', { url: mouseUrl, page: 1, scope: 'current_product', cacheMode: 'refresh' });
  const second = await call('get_product_reviews', { url: mouseUrl, page: 2, scope: 'current_product', cacheMode: 'refresh' });
  for (const [index, result] of [first, second].entries()) {
    assert.equal(result.data.pagination.page, index + 1);
    assert.equal(result.data.scope, 'current_product');
    assert.ok(result.data.items.length >= 2);
    assert.ok(result.data.items.every((item) => item.productId === '10809171724' && item.textComplete === true));
  }
  const ids = [...first.data.items, ...second.data.items].map((item) => item.reviewId);
  assert.equal(new Set(ids).size, ids.length, '翻页不能重用上一页残留评论');
  examples['suning-reviews-v1-mouse-page-1'] = first.data;
  examples['suning-reviews-v1-mouse-page-2'] = second.data;

  const cluster = await call('get_product_reviews', { url: mouseUrl, scope: 'cluster_all', cacheMode: 'refresh' });
  assert.equal(cluster.data.scope, 'cluster_all');
  assert.ok(cluster.data.items.some((item) => item.productId !== '10809171724'), '聚类范围实证应包含其他SKU，并保留其编号');
  examples['suning-reviews-v1-mouse-cluster'] = cluster.data;

  const kettle = await call('get_product_reviews', { url: kettleUrl, scope: 'current_product', cacheMode: 'refresh' });
  assert.ok(kettle.data.items.length > 0);
  assert.ok(kettle.data.items.every((item) => item.productId === '12439901869' && item.textComplete === true));
  examples['suning-reviews-v1-kettle-page-1'] = kettle.data;

  const cached = await call('get_product_reviews', { url: mouseUrl, page: 1, scope: 'current_product', cacheMode: 'prefer_cache' });
  assert.equal(cached.cache.hit, true);
  assert.equal(cached.runtime.browserUsed, false);
  assert.equal(cached.data.collectedAt, first.data.collectedAt);
  const liveCalls = receipt.calls.filter((entry) => entry.runtime?.browserUsed);
  assert.equal(liveCalls.filter((entry) => !entry.runtime.browserReused).length, 1);
  receipt.summary = { toolCount: listed.tools.length,
    variants: Object.fromEntries(['mouse', 'kettle'].map((name) => [name, examples['suning-variants-v1-' + name].coverage])),
    currentProductReviewsFromTwoPages: ids.length, distinctReviewIds: new Set(ids).size,
    currentProductCount: first.data.summary.totalCount, clusterCount: cluster.data.summary.totalCount,
    kettleReviews: kettle.data.items.length,
    liveBrowserCalls: liveCalls.length, newBrowserCount: 1, cachedCalls: 1 };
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
  const prefix = 'extended-tools-' + startedAt.replace(/[:.]/g, '-');
  await writeFile(path.join(directory, prefix + '.json'), JSON.stringify(receipt, null, 2), 'utf8');
  for (const [name, data] of Object.entries(examples)) {
    await writeFile(path.join(directory, prefix + '-' + name + '.json'), JSON.stringify(data, null, 2), 'utf8');
  }
  console.log('真实验收记录：' + path.join(directory, prefix + '.json'));
}
