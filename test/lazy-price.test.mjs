import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { priceLoaded, normalizeCards } from '../src/collector.mjs';
import { readCards, cardSelector, priceSelector } from '../src/suning.mjs';

test('真实浏览器等待延迟价格，不能把 ¥ 占位符保存为空价格', async () => {
  // 纯本地测试页面，不访问电商网站，也不使用登录态。
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <ul id="product-list"><li class="item-wrap">
        <div class="title-selling-point"><a href="https://product.suning.com/0000000000/123.html">本地测试商品</a></div>
        <span class="def-price">¥</span>
      </li></ul>
      <script>setTimeout(() => { document.querySelector('.def-price').innerText = '¥45.00'; }, 300);</script>
    `);
    await page.waitForFunction(priceLoaded, { selector: cardSelector, priceSelector, index: 0 });
    const raw = await page.locator(cardSelector).evaluateAll(readCards);
    const products = normalizeCards(raw, {
      platform: 'suning', sourceUrl: 'https://search.suning.com/test/',
      collectedAt: '2026-11-28T00:00:00Z', limit: 1,
    });
    assert.equal(products.length, 1);
    assert.equal(products[0].price, 45);
    assert.equal(products[0].priceText, '¥45.00');
  } finally {
    await browser.close();
  }
});
