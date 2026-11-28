import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveProductUrl, listSources } from '../src/sources.mjs';
import { pageState } from '../src/collector.mjs';
import { ShoppingAgentTools } from '../src/agent-tools.mjs';

test('详情工具仅接受已验证来源的原始商品链接，剔除追踪参数', () => {
  assert.deepEqual(resolveProductUrl('https://product.suning.com/0000000000/10809171724.html?tracking=1'), {
    platform: 'suning', productId: '10809171724', url: 'https://product.suning.com/0000000000/10809171724.html',
  });
  assert.deepEqual(resolveProductUrl('https://item.taobao.com/item.htm?id=1069027486646&tracking=1'), {
    platform: 'taobao', productId: '1069027486646', url: 'https://item.taobao.com/item.htm?id=1069027486646',
  });
  assert.deepEqual(resolveProductUrl('https://product.dangdang.com/11639760179.html?tracking=1'), {
    platform: 'dangdang', productId: '11639760179', url: 'https://product.dangdang.com/11639760179.html',
  });
  assert.equal(resolveProductUrl('https://www.apple.com.cn/apple-vision-pro/specs/').sourceRole, 'manufacturer_specs');
  assert.throws(() => resolveProductUrl('https://www.apple.com.cn/iphone/'), /已验证|范围/);
  for (const url of ['file:///C:/Windows/test.txt', 'https://localhost/test', 'https://product.suning.com.evil.test/1/2.html',
    'https://user:secret@item.taobao.com/item.htm?id=1', 'https://item.taobao.com:8443/item.htm?id=1']) {
    assert.throws(() => resolveProductUrl(url));
  }
});

test('京东新的频控域名和天猫异常正文都不能误判为商品成功', () => {
  assert.equal(pageState({url:'https://pc-frequent-pro.pf.jd.com/',title:'PC频控页 -京东商城',text:'',cardCount:0}), 'blocked');
  assert.equal(pageState({url:'https://detail.tmall.com/item.htm?id=1',title:'商品',text:'访问异常提示 系统检测到当前访问存在异常',cardCount:1}), 'blocked');
  assert.equal(pageState({url:'https://product.dangdang.com/1.html',title:'405',text:'',cardCount:0}), 'blocked');
});

test('不支持的链接在启动浏览器前失败，能力清单不把天猫和京东列为详情成功', async () => {
  let launches = 0;
  const tools = new ShoppingAgentTools({ launchBrowser: async () => { launches += 1; }, saveResults: false });
  await assert.rejects(tools.getProductDetail({url:'https://example.org/product/1'}));
  assert.equal(launches, 0);
  assert.ok(listSources().unsupportedSources.some((source) => source.id === 'jd'));
  assert.ok(!listSources().sources.some((source) => source.id === 'tmall'));
});
