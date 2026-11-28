import { parseArgs } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openBrowser, outputDir } from '../src/browser.mjs';
import { normalizeCards, pageState, priceLoaded } from '../src/collector.mjs';

const { values } = parseArgs({
  options: {
    platform: { type: 'string', default: 'suning' },
    query: { type: 'string' },
    limit: { type: 'string', default: '12' },
    'timeout-seconds': { type: 'string', default: '600' },
  },
});
if (!['jd', 'suning'].includes(values.platform)) throw new Error('--platform 仅支持 jd 或 suning');
if (!values.query?.trim()) throw new Error('请指定关键词，例如 npm run collect -- --query "无线鼠标"');
const limit = Number(values.limit);
const timeoutSeconds = Number(values['timeout-seconds']);
if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error('--limit 必须为 1 到 30 的整数');
if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 1800) throw new Error('--timeout-seconds 必须为 10 到 1800 的整数');
const adapter = await import(`../src/${values.platform}.mjs`);

async function snapshotPage(page) {
  return page.evaluate((selector) => ({
    url: location.href,
    title: document.title,
    text: document.body?.innerText.slice(0, 7000) || '',
    cardCount: document.querySelectorAll(selector).length,
  }), adapter.cardSelector);
}

async function assertReadable(page) {
  const state = pageState(await snapshotPage(page));
  if (state !== 'products') throw new Error(`采集过程中页面状态变为 ${state}，已停止且不生成本次结果。请人工检查页面。`);
}

const context = await openBrowser(values.platform);
let stopping = false;
async function stop() {
  stopping = true;
  await context.close();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  const page = context.pages()[0] || await context.newPage();
  const targetUrl = adapter.searchUrl(values.query.trim());
  console.log(`打开 ${values.platform} 搜索：${values.query.trim()}`);
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  console.log('如出现登录或验证，请在浏览器中人工完成。商品列表就绪后自动采集。');
  let manualNotice = false;
  let previousState;
  const deadline = Date.now() + timeoutSeconds * 1000;
  while (true) {
    if (stopping || page.isClosed()) throw new Error('采集已停止。');
    // 一次页面求值获取状态；若恰逢人工登录跳转，仅等待新文档，不重发请求。
    let snapshot;
    try {
      snapshot = await snapshotPage(page);
    } catch (error) {
      if (!error.message.includes('Execution context was destroyed')) throw error;
      await page.waitForLoadState('domcontentloaded', { timeout: 20_000 });
      if (Date.now() > deadline) throw new Error('等待登录跳转超时。');
      continue;
    }
    const state = pageState(snapshot);
    if (state !== previousState) {
      console.log(`页面状态：${state}；商品卡片：${snapshot.cardCount}`);
      previousState = state;
    }
    if (state === 'blocked') throw new Error('平台提示访问频繁或页面异常，已停止采集。请稍后人工访问；不会重试或生成商品数据。');
    if (state === 'products') break;
    if (state === 'empty') throw new Error('页面显示没有符合条件的商品，请更换关键词。');
    if (state === 'manual' && !manualNotice) {
      console.log('等待人工登录/验证中……请直接在浏览器里操作。');
      manualNotice = true;
    }
    if (Date.now() > deadline) throw new Error('等待商品列表超时。可能仍需人工验证或页面结构已变化，未生成商品数据。');
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  const cards = page.locator(adapter.cardSelector);
  const count = Math.min(await cards.count(), limit);
  // 商品价格和图片会懒加载，逐张滚动进视野，不能只读取首屏的空壳卡片。
  for (let i = 0; i < count; i += 1) {
    await assertReadable(page);
    await cards.nth(i).scrollIntoViewIfNeeded();
    await page.waitForFunction(priceLoaded,
      { selector: adapter.cardSelector, priceSelector: adapter.priceSelector, index: i }, { timeout: 10_000 })
      .catch((error) => { if (error.name !== 'TimeoutError') throw error; });
  }
  await assertReadable(page);
  const sourceUrl = page.url();
  const collectedAt = new Date().toISOString();
  const rawCards = await cards.evaluateAll(adapter.readCards);
  const products = normalizeCards(rawCards, { sourceUrl, collectedAt, limit, platform: values.platform });
  if (products.length === 0) throw new Error('没有解析出有效商品。页面选择器需要适配，未生成商品数据。');
  const result = {
    schemaVersion: 1,
    platform: values.platform,
    query: values.query.trim(),
    collectedAt,
    sourceUrl,
    count: products.length,
    priceNote: '仅为采集时页面显示价格，可能因规格、地区、会员或优惠变化；无历史价格数据。',
    products,
  };
  await mkdir(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, `${values.platform}-${collectedAt.replace(/[:.]/g, '-')}.json`);
  await writeFile(outputPath, JSON.stringify(result, null, 2), 'utf8');
  console.log(`已采集 ${products.length} 件真实商品，${products.filter((p) => p.price === null).length} 件未显示明确价格。`);
  console.log(`结果文件：${outputPath}`);
} finally {
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  await context.close();
}
