import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { collect, readReviewPage, stateIgnoredSelectors } from '../src/suning-reviews.mjs';

const url = 'https://product.suning.com/0000000000/123.html';

function fixture({ sameIds = false, wrongProduct = false, uncertain = false } = {}) {
  return `<h1 id="itemDisplayName">测试商品</h1>
    <button id="productCommTitle" onclick="document.querySelector('.rv-wrap').style.display='block'">评价</button>
    <div class="rv-wrap" style="display:none"></div>
    <script>
      let currentPage=1, currentScope='cluster_all';
      const sameIds=${sameIds}, wrongProduct=${wrongProduct}, uncertain=${uncertain};
      function render(){
        const pid=currentScope==='current_product'&&!wrongProduct?'000123':'000999';
        const rid=sameIds?'100':String(currentPage*100+(currentScope==='current_product'?1:2));
        document.querySelector('.rv-wrap').innerHTML=
          '<ul class="rv-place-item"><li class="now" data-type="total" data-num="'+(currentScope==='current_product'?20:99)+'"><a>全部</a></li></ul>'+
          '<ul class="rv-curCmmdty-item"><li><a onclick="toggleScope()"><span class="'+(currentScope==='current_product'?'check':'uncheck')+'">只看当前商品</span></a></li></ul>'+
          '<div class="rv-main-target"><div class="rv-target-item"><div class="rv-target-list" data-rid="'+rid+'" data-pid="'+pid+'">'+
          '<div class="username">不能进入结果的用户名</div><div class="topic-body"><p class="body-content">'+(uncertain?'内容...':'第'+currentPage+'页完整正文：访问频繁不是页面频控')+'</p>'+
          '<div class="body-reply"><div class="content"><p>[当天追加]追评全文</p></div></div>'+
          '<div class="body-info"><div class="date"><span>2026-11-29 00:00:00</span><span>IP属地不可采集</span></div></div>'+
          '<div class="body-area"><textarea>回复输入框不可采集</textarea></div></div>'+
          '<div class="topic-label"><li><span class="key">颜色：</span>黑色</li><li><span class="key">来自：</span>客户端</li></div>'+
          '<div class="body-images-target"><img src="//image.suning.cn/example.jpg"><img src="javascript:alert(1)"></div></div></div></div>'+
          '<div class="ui-page"><a class="change '+(currentPage===1?'current':'')+'" data-num="1" onclick="turn(1)">1</a><a class="change '+(currentPage===2?'current':'')+'" data-num="2" onclick="turn(2)">2</a>'+
          '<a class="prev '+(currentPage===1?'prev-disable':'')+'" onclick="turn(1)">上一页</a><a class="next '+(currentPage===2?'next-disable':'')+'" onclick="turn(2)">下一页</a></div>';
      }
      function toggleScope(){currentScope=currentScope==='cluster_all'?'current_product':'cluster_all';document.querySelector('.rv-curCmmdty-item span').className=currentScope==='current_product'?'check':'uncheck';setTimeout(render,120);}
      function turn(n){currentPage=n;document.querySelectorAll('.ui-page .change').forEach(a=>a.classList.toggle('current',Number(a.dataset.num)===n));setTimeout(render,120);}
      render();
    </script>`;
}

async function harness(t, options = {}) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture(options) }));
  await page.goto(url);
  return page;
}

test('评论范围与分页等待正文节点替换，拒绝仅页码提前变化造成的旧数据', async t => {
  const page = await harness(t);
  let checks = 0;
  const data = await collect(page, {url,page:2,limit:20}, {checkpoint:async()=>{checks++;}});
  assert.equal(data.scope,'current_product');
  assert.equal(data.summary.totalCount,20);
  assert.equal(data.pagination.page,2);
  assert.equal(data.pagination.hasNextPage,false);
  assert.equal(data.pagination.nextPage,null);
  assert.equal(data.items[0].reviewId,'201');
  assert.equal(data.items[0].productId,'123');
  assert.match(data.items[0].text,/第2页/);
  assert.equal(data.items[0].textComplete,true);
  assert.ok(checks>=6);
});

test('同ID列表切范围也等待重渲染，保留追评并排除账号、IP及输入框', async t => {
  const page = await harness(t,{sameIds:true});
  const data = await collect(page,{url,page:1,limit:1});
  assert.equal(data.summary.totalCount,20);
  assert.equal(data.items[0].productId,'123');
  assert.equal(data.items[0].variantText,'颜色：黑色');
  assert.deepEqual(data.items[0].followUps,[{text:'[当天追加]追评全文',publishedAtText:null}]);
  assert.deepEqual(data.items[0].merchantReplies,[]);
  assert.deepEqual(data.items[0].images,['https://image.suning.cn/example.jpg']);
  assert.equal(data.items[0].rating,null);
  assert.doesNotMatch(JSON.stringify(data),/不能进入结果的用户名|IP属地不可采集|回复输入框不可采集/);
  assert.deepEqual(stateIgnoredSelectors,['.rv-target-list']);
});

test('显式聚类范围保留每条真实商品编号，不把它归给目标商品', async t => {
  const page = await harness(t);
  const data = await collect(page,{url,scope:'cluster_all',page:1,limit:20});
  assert.equal(data.scope,'cluster_all');
  assert.equal(data.productId,'123');
  assert.equal(data.items[0].productId,'999');
  assert.equal(data.summary.totalCount,99);
});

test('未知截断标记fullText缺失，当前商品混入其他SKU直接失败', async t => {
  const page = await harness(t,{uncertain:true});
  const data = await collect(page,{url,scope:'current_product'});
  assert.equal(data.items[0].textComplete,null);
  assert.deepEqual(data.missingFields,['fullText']);
  await page.locator('.rv-target-list').evaluate(e=>e.dataset.pid='000999');
  await assert.rejects(collect(page,{url,scope:'current_product'}),/混入其他商品/);
});

test('逐页范围不可访问、无效请求和调用取消明确失败', async t => {
  const page = await harness(t);
  await assert.rejects(collect(page,{url,page:3}),/超出当前网页可访问范围/);
  await assert.rejects(collect(page,{url,page:0}),/评论页码/);
  await assert.rejects(collect(page,{url,limit:21}),/评论条数/);
  await assert.rejects(collect(page,{url,scope:'unknown'}),/评论范围/);
  const controller = new AbortController(); controller.abort(new Error('调用取消'));
  await assert.rejects(collect(page,{url},{signal:controller.signal}),/调用取消/);
  const state = await page.evaluate(readReviewPage);
  assert.equal(state.currentPage,2);
});
