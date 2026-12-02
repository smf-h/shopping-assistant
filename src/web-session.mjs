import { ShoppingAgentTools } from './agent-tools.mjs';
import { compareProducts, demoMessages, demoView, explicitBudget, productFromDetail } from './web-products.mjs';
import { resolveProductUrl } from './sources.mjs';

const isPending = result => Boolean(result.sessionId && ['needs_login_or_verification', 'not_ready', 'wrong_page'].includes(result.status));
const isSuccess = result => result.status === 'ok' || result.status === 'partial';

function conflict(message) {
  return Object.assign(new Error(message), { statusCode: 409 });
}

export class ShoppingWebSession {
  constructor({ ai = null, tools = new ShoppingAgentTools() } = {}) {
    this.ai = ai;
    this.tools = tools;
    this.revision = 0;
    this.clear();
  }

  snapshot() {
    return { revision: this.revision, aiReady: Boolean(this.ai), mode: this.mode, status: this.status,
      messages: this.messages, view: this.view, notice: this.notice, pending: this.pending ? {
        targetUrl: this.pending.result.targetUrl, expiresAt: this.pending.result.expiresAt, status: this.pending.result.status,
      } : null };
  }

  update(patch) {
    Object.assign(this, patch);
    this.revision += 1;
  }

  addMessage(role, content) {
    this.update({ messages: [...this.messages, { role, content }].slice(-24) });
  }

  clear() {
    this.lastPlan = null;
    this.lastProducts = [];
    this.lastCachedSearch = false;
    this.pending = null;
    this.update({ mode: null, status: 'idle', messages: [], view: null, notice: null });
  }

  async reset() {
    await this.cancel();
    this.clear();
  }

  demo(category) {
    this.assertAvailable();
    this.clear();
    const budget = category === 'kettle' ? 85 : 100;
    this.update({ demoCategory: category, mode: 'demo', status: 'done', messages: demoMessages(category),
      view: demoView(category, budget), notice: null });
  }

  message(content) {
    this.assertAvailable();
    if (this.mode === 'demo') {
      this.demoMessage(content);
      return;
    }
    if (!this.ai) throw conflict('请先配置本地模型，或打开历史样例。');
    this.update({ mode: 'live' });
    this.addMessage('user', content);
    this.run('正在理解你的选购需求…', signal => this.planAndCollect(content, signal));
  }

  demoMessage(content) {
    const maxPrice = explicitBudget(content);
    this.addMessage('user', content);
    if (maxPrice === null) {
      this.addMessage('assistant', '这里使用固定的历史商品资料。你可以说“预算改到 80 元”，我会按新的预算重新对比这组商品。');
      return;
    }
    this.update({ view: demoView(this.demoCategory, maxPrice) });
    this.addMessage('assistant', `已按 ${maxPrice} 元预算重新比较这组历史样例。`);
  }

  assertAvailable() {
    if (this.work || this.pending || this.closingPending) throw conflict('请先等待、继续或取消当前查询。');
  }

  run(notice, operation) {
    const controller = new AbortController();
    const { signal } = controller;
    this.update({ status: 'working', notice });
    const done = Promise.resolve().then(() => operation(signal)).catch(error => {
      if (!signal.aborted) this.update({ status: 'error', notice: error.message });
    }).finally(() => {
      this.work = null;
      if (signal.aborted) this.update({ status: 'cancelled', notice: '已取消本次查询。' });
    });
    this.work = { controller, done };
  }

  async planAndCollect(content, signal) {
    const proposed = await this.ai.plan({
      latestRequest: content, conversation: this.messages.slice(-10, -1), previousPlan: this.lastPlan,
      availableCandidates: this.lastProducts.length,
    }, signal);
    const plan = { ...proposed, maxPrice: explicitBudget(content) ?? proposed.maxPrice };
    signal.throwIfAborted();
    if (plan.action === 'ask') {
      this.addMessage('assistant', plan.question);
      this.update({ status: 'clarify', notice: this.view ? '商品区保留上一轮的结果。' : null });
      return;
    }

    if (!this.tools.listSources().sources.some(source => source.id === 'suning' && source.search)) {
      throw new Error('苏宁搜索来源当前未启用。');
    }
    const link = content.match(/https:\/\/product\.suning\.com\/\d+\/\d+\.html/)?.[0];
    if (plan.action === 'reuse' && this.lastProducts.length && !link) {
      plan.query ||= this.lastPlan.query;
      await this.present({ plan, products: this.lastProducts, cachedSearch: this.lastCachedSearch, notices: [] }, signal);
      return;
    }
    if (!plan.query && !link) throw new Error('本轮未识别到可搜索的商品，请补充商品名称。');
    this.lastPlan = plan;
    this.lastProducts = [];
    this.lastCachedSearch = false;
    this.update({ view: null });
    await this.collect({ plan, products: [], cursor: 0, urls: link ? [resolveProductUrl(link).url] : null, notices: [] }, signal);
  }

  async collect(task, signal, resumed = null) {
    const callOptions = { signal };
    if (!task.urls) {
      this.update({ notice: `正在苏宁搜索「${task.plan.query}」…` });
      const search = resumed ?? await this.tools.searchProducts({
        query: task.plan.query, limit: 6, platform: 'suning', timeoutMs: 35000,
      }, callOptions);
      signal.throwIfAborted();
      if (isPending(search)) return this.waitForBrowser(task, search);
      if (!isSuccess(search)) return this.finishWithoutResult(search);
      task.cachedSearch = search.cache?.hit === true;
      const candidates = [...search.data.products];
      if (task.plan.maxPrice !== null) {
        const hasBudgetEvidence = card => card.price != null && card.price <= task.plan.maxPrice;
        candidates.sort((left, right) => Number(hasBudgetEvidence(right)) - Number(hasBudgetEvidence(left)));
      }
      task.urls = [...new Set(candidates.map(candidate => resolveProductUrl(candidate.productUrl))
        .filter(target => target.platform === 'suning').map(target => target.url))].slice(0, 3);
      resumed = null;
    }

    while (task.cursor < task.urls.length) {
      const url = task.urls[task.cursor];
      this.update({ notice: `正在读取商品详情 ${task.cursor + 1} / ${task.urls.length}…` });
      let result;
      try { result = resumed ?? await this.tools.getProductDetail({ url, timeoutMs: 35000 }, callOptions); }
      catch (error) {
        if (signal.aborted || !task.products.length) throw error;
        task.notices.push(`后续详情未读完：${error.message}`);
        break;
      }
      signal.throwIfAborted();
      if (isPending(result)) return this.waitForBrowser(task, result);
      resumed = null;
      task.cursor += 1;
      if (isSuccess(result)) task.products.push(productFromDetail(result.data, { cached: result.cache?.hit }));
      else {
        task.notices.push(result.message || '一件商品详情未取得。');
        if (result.status === 'blocked' || result.status === 'expired') {
          if (!task.products.length) return this.finishWithoutResult(result);
          break;
        }
      }
    }

    if (!task.products.length) {
      this.update({ status: task.notices.length ? 'error' : 'empty', notice: task.notices.join(' ') || '本次没有找到匹配的苏宁商品。' });
      return;
    }
    await this.present(task, signal);
  }

  async present(task, signal) {
    this.update({ notice: '正在根据已读取的参数核对需求…' });
    const { plan, products } = task;
    const assessment = await this.ai.compare({
      concern: plan,
      products: products.map(({ title, price, specifications }) => ({ title, price, specifications })),
    }, signal);
    signal.throwIfAborted();
    const view = compareProducts(plan, products, assessment, task);
    this.lastPlan = plan;
    this.lastProducts = products;
    this.lastCachedSearch = task.cachedSearch === true;
    this.update({ view, notice: task.notices.join(' ') || null, status: 'done' });
    this.addMessage('assistant', view.recommendation);
  }

  waitForBrowser(task, result) {
    this.pending = { task, result };
    this.update({ status: 'waiting_browser', notice: `${result.message} 请在已打开的苏宁浏览器完成操作，再点继续。` });
  }

  finishWithoutResult(result) {
    const status = ['blocked', 'empty', 'cancelled'].includes(result.status) ? result.status : 'error';
    this.update({ status, notice: result.message || '本次未取得商品资料。' });
  }

  resume() {
    if (this.work || this.closingPending || !this.pending) throw conflict('当前没有可继续的浏览器任务。');
    const { task, result } = this.pending;
    this.pending = null;
    this.run('正在继续读取苏宁商品…', async signal => {
      const continued = await this.tools.resumeProductDetail({ sessionId: result.sessionId }, { signal });
      signal.throwIfAborted();
      await this.collect(task, signal, continued);
    });
  }

  async cancel() {
    if (this.closingPending) throw conflict('正在释放浏览器，请稍等。');
    const active = this.work;
    if (active) {
      active.controller.abort();
      await active.done;
    }
    if (this.pending) {
      this.closingPending = true;
      try {
        await this.tools.closeSession({ sessionId: this.pending.result.sessionId });
        this.pending = null;
        this.update({ status: 'cancelled', notice: '已取消本次查询。' });
      } finally { this.closingPending = false; }
    }
  }

  async close() {
    try { await this.cancel(); }
    finally { await this.tools.close(); }
  }
}
