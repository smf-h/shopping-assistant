import test from 'node:test';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readDetail } from '../src/details/apple.mjs';

test('官方规格保留段落分隔和测试条件，不把技术资料当商家报价', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    const url = 'https://www.apple.com.cn/apple-vision-pro/specs/';
    // 全部请求由本地测试页面响应，不访问Apple官网。
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
      <main><section class="section-techspecs"><h1>Apple Vision Pro 技术规格</h1>
      <div class="techspecs-row"><div class="techspecs-rowheader">显示屏<sup class="footnote">1</sup></div>
      <div class="techspecs-column"><p><strong>镜像我的视野</strong>通过隔空播放</p>
      <p>内容说明</p><ul><li>规格一</li><li>规格二</li></ul></div></div></section></main>
      <div class="ac-gf-sosumi">测试条件：实际结果可能有所不同。</div>
    ` }));
    await page.goto(url);
    const result = await page.evaluate(readDetail);
    assert.equal(result.title, 'Apple Vision Pro 技术规格');
    assert.equal(result.productId, 'apple-vision-pro');
    assert.equal(result.specifications[0].name, '显示屏');
    assert.equal(result.specifications[0].value, '镜像我的视野 通过隔空播放 内容说明 规格一 规格二');
    assert.equal(result.priceText, null);
    assert.equal(result.shopName, null);
    assert.deepEqual(result.options, []);
    assert.deepEqual(result.reviews, []);
    assert.ok(result.descriptionText.includes('实际结果可能有所不同'));
  } finally { await browser.close(); }
});
