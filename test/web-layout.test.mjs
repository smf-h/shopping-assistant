import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createWebApp } from '../src/web-server.mjs';
import { ShoppingWebSession } from '../src/web-session.mjs';

test('桌面首屏完整容纳首页与两类选购结果，长资料在区域内滚动', { timeout: 60_000 }, async t => {
  const session = new ShoppingWebSession({ ai: null, tools: { close: async () => {} } });
  const server = createWebApp(session).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(async () => {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    await session.close();
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const base = `http://127.0.0.1:${server.address().port}`;
  const overflow = [];
  const inspect = async label => {
    const size = await page.evaluate(() => ({
      viewport: { width: innerWidth, height: innerHeight },
      document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
    }));
    if (size.document.width > size.viewport.width + 1 || size.document.height > size.viewport.height + 1) {
      overflow.push({ label, ...size });
    }
  };
  for (const viewport of [{ width: 1366, height: 768 }, { width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 1366, height: 650 }]) {
    await page.setViewportSize(viewport);
    await session.reset();
    await page.goto(base);
    await page.locator('#start-input').waitFor();
    await inspect('首页');
    const examples = await page.locator('.examples').boundingBox();
    assert.ok(examples && examples.y >= 0 && examples.y + examples.height <= viewport.height, '首页需求入口与示例应在首屏内');
    for (const category of ['kettle', 'mouse']) {
      await session.reset();
      await page.reload();
      await page.locator(`[data-demo="${category}"]`).click();
      await page.locator('.card').first().waitFor();
      await inspect(category);
      const input = await page.locator('#chat-form').boundingBox();
      assert.ok(input && input.y + input.height <= viewport.height + 1, '追问输入应在首屏内');
      const results = await page.locator('#results-content').evaluate(node => ({ height: node.clientHeight, content: node.scrollHeight }));
      assert.ok(results.content <= results.height + 1, `${category} 的正常商品、对比、建议应完整可见：${JSON.stringify({ viewport, results })}`);
      session.update({ notice: '部分资料尚未取得，已有参数仍可比较，未知项会明确标注。' });
      await page.reload();
      await page.locator('.card').first().waitFor();
      const partial = await page.locator('#results-content').evaluate(node => ({ height: node.clientHeight, content: node.scrollHeight }));
      assert.ok(partial.content <= partial.height + 1, `${category} 的部分信息提示也不能把建议挤出首屏：${JSON.stringify({ viewport, partial })}`);
    }
  }
  t.diagnostic(JSON.stringify({ overflow }));
  assert.deepEqual(overflow, [], '页面不能因固定大字号和内容堆叠而超出桌面视口');

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByRole('tab', { name: '完整对比', exact: true }).click();
  await assert.doesNotReject(() => page.locator('.comparison table').waitFor());
  assert.equal(await page.locator('.card').first().isVisible(), false);
  await page.getByRole('tab', { name: '完整对比', exact: true }).press('ArrowLeft');
  assert.equal(await page.locator('.card').first().isVisible(), true);
  await page.getByRole('button', { name: /查看雷柏 1620详情/ }).click();
  await page.locator('dialog[open]').waitFor();
  const original = await page.locator('.detail-footer a').boundingBox();
  assert.ok(original && original.y + original.height <= 768, '来源入口应固定在详情抽屉底部');
  await page.getByRole('tab', { name: '来源与说明' }).click();
  assert.match(await page.locator('#detail-sources').innerText(), /历史样例/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog').isVisible(), false);

  const view = session.snapshot().view;
  session.update({
    messages: Array.from({ length: 24 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `第 ${index + 1} 条完整需求：预算、连接、供电与使用场景都需要继续核对。`.repeat(3) })),
    view: { ...view, dimensions: Array.from({ length: 45 }, (_, index) => ({ label: `完整参数 ${index + 1}`, values: view.products.map(() => '需要保留的完整参数信息') })) },
  });
  await page.reload();
  await page.locator('.card').first().waitFor();
  await inspect('长对话与45行参数');
  const scroll = await page.evaluate(() => {
    const log = document.getElementById('messages');
    const table = document.querySelector('.table-wrap');
    return { messagesScrollable: log.scrollHeight > log.clientHeight, tableScrollable: table.scrollHeight > table.clientHeight,
      inputBottom: document.getElementById('chat-form').getBoundingClientRect().bottom };
  });
  assert.ok(scroll.messagesScrollable && scroll.tableScrollable);
  assert.ok(scroll.inputBottom <= 768);
  assert.deepEqual(overflow, []);
  assert.deepEqual(errors, []);
});
