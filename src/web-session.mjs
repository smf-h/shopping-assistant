import { ShoppingAgentTools } from './agent-tools.mjs';
import { compareProducts, demoMessages, demoView, explicitBudget, productFromDetail } from './web-products.mjs';
import { resolveProductUrl } from './sources.mjs';
import { MAX_CANDIDATES } from './deepseek.mjs';

const isPending = result => Boolean(result.sessionId && ['needs_login_or_verification', 'not_ready', 'wrong_page'].includes(result.status));
const isSuccess = result => result.status === 'ok' || result.status === 'partial';
const MAX_SEARCHES = 2;
const BATCH_SIZE = 3;

function normalizedQuery(query) { return query.trim().replace(/\s+/g, ' '); }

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
    this.lastSearches = [];
    this.lastSeen = [];
    this.lastDirect = false;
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
    const followUp = ['reuse', 'more'].includes(plan.action) && this.lastPlan && !link;
    if (followUp) plan.query ||= this.lastPlan.query;
    if (!plan.query && !link) throw new Error('本轮未识别到可搜索的商品，请补充商品名称。');
    const task = { plan, request: content, products: followUp ? [...this.lastProducts] : [],
      searches: followUp ? [...this.lastSearches] : [], seen: new Set(followUp ? this.lastSeen : []),
      cachedSearch: followUp && this.lastCachedSearch, rounds: 0, notices: [],
      direct: Boolean(link || (followUp && plan.action === 'reuse' && this.lastDirect)), batch: null };
    if (!followUp) {
      this.lastPlan = plan;
      this.lastProducts = [];
      this.lastCachedSearch = false;
      this.lastSearches = [];
      this.lastSeen = [];
      this.lastDirect = task.direct;
      this.update({ view: null });
      if (link) task.batch = { urls: [resolveProductUrl(link).url], cursor: 0 };
      else if (!this.scheduleSearch(task, plan.query)) throw new Error('本轮未得到有效的苏宁商品关键词。');
    } else if (plan.action === 'more' || !task.products.length) {
      if (this.scheduleSearch(task, plan.query)) this.makeRoom(task, this.view);
    }
    await this.collect(task, signal);
  }

  scheduleSearch(task, query) {
    const term = normalizedQuery(query);
    if (!term || /https?:\/\//i.test(term)) return false;
    const previous = task.searches.findLast(search => search.query.toLowerCase() === term.toLowerCase());
    // 同词优先查看上一页未展开的候选，否则只按页面返回的下一页继续。
    if (previous && !previous.unread && previous.nextPage == null) return false;
    const page = previous?.unread ? previous.page : previous?.nextPage ?? 1;
    task.rounds += 1;
    task.batch = { query: term, page, urls: null, cursor: 0 };
    return true;
  }

  makeRoom(task, view) {
    if (task.products.length > MAX_CANDIDATES - BATCH_SIZE) task.products = view.products;
  }

  async readBatch(task, signal, resumed) {
    const batch = task.batch;
    const callOptions = { signal };
    if (!batch.urls) {
      const stage = task.rounds > 1 || task.products.length ? '正在补查' : '正在苏宁搜索';
      this.update({ notice: `${stage}「${batch.query}」…` });
      const search = resumed ?? await this.tools.searchProducts({
        query: batch.query, page: batch.page, limit: 6, platform: 'suning', timeoutMs: 25000,
        excludeProductUrls: [...task.seen].slice(-300),
      }, callOptions);
      signal.throwIfAborted();
      if (isPending(search)) return this.waitForBrowser(task, search);
      if (!isSuccess(search)) {
        task.searches.push({ query: batch.query, page: batch.page, received: 0, unread: 0, nextPage: null });
        if (search.status !== 'empty') task.failure = search;
        return;
      }
      task.cachedSearch ||= search.cache?.hit === true;
      const candidates = [...search.data.products];
      if (task.plan.maxPrice !== null) {
        const hasBudgetEvidence = card => card.price != null && card.price <= task.plan.maxPrice;
        candidates.sort((left, right) => Number(hasBudgetEvidence(right)) - Number(hasBudgetEvidence(left)));
      }
      const urls = [...new Set(candidates.map(candidate => resolveProductUrl(candidate.productUrl))
        .filter(target => target.platform === 'suning').map(target => target.url))].filter(url => !task.seen.has(url));
      batch.urls = urls.slice(0, Math.min(BATCH_SIZE, MAX_CANDIDATES - task.products.length));
      const pagination = search.data.pagination;
      const nextPage = pagination?.hasNextPage === true && Number.isInteger(pagination.nextPage)
        && pagination.nextPage > batch.page && pagination.nextPage <= 100 ? pagination.nextPage : null;
      task.searches.push({ query: batch.query, page: batch.page, received: urls.length, unread: urls.length - batch.urls.length, nextPage });
      resumed = null;
    }

    while (batch.cursor < batch.urls.length) {
      const url = batch.urls[batch.cursor];
      this.update({ notice: `正在读取商品详情 ${batch.cursor + 1} / ${batch.urls.length}…` });
      let result;
      try { result = resumed ?? await this.tools.getProductDetail({ url, timeoutMs: 25000 }, callOptions); }
      catch (error) {
        if (signal.aborted || !task.products.length) throw error;
        task.failure = { status: 'error', message: `后续详情未读完：${error.message}` };
        return;
      }
      signal.throwIfAborted();
      if (isPending(result)) return this.waitForBrowser(task, result);
      resumed = null;
      batch.cursor += 1;
      task.seen.add(url);
      if (isSuccess(result)) task.products.push(productFromDetail(result.data, { cached: result.cache?.hit }));
      else {
        if (['blocked', 'expired', 'cancelled'].includes(result.status)) {
          task.failure = result;
          return;
        }
        task.notices.push(result.message || '一件商品详情未取得。');
      }
    }
  }

  async collect(task, signal, resumed = null) {
    // 每批证据都交回模型。人工暂停时 batch 保留原游标和已取到的详情。
    for (;;) {
      signal.throwIfAborted();
      if (task.batch) {
        await this.readBatch(task, signal, resumed);
        if (this.pending) return;
        task.batch = null;
        resumed = null;
      }
      if (task.failure && !task.products.length) return this.finishWithoutResult(task.failure);

      const remainingSearches = task.direct || task.failure ? 0 : MAX_SEARCHES - task.rounds;
      this.update({ notice: task.products.length
        ? `已取得 ${task.products.length} 件商品资料，正在判断是否需要补查或追问…`
        : '本批未取得商品资料，正在判断是否需要调整搜索…' });
      const { plan, products } = task;
      const assessment = await this.ai.compare({
        concern: plan, latestRequest: task.request, remainingSearches, searches: task.searches.slice(-6),
        products: products.map(({ title, price, specifications }) => ({ title, price, specifications })),
      }, signal);
      signal.throwIfAborted();
      const view = products.length ? compareProducts(plan, products, assessment, task) : null;
      const next = assessment.next;
      if (next.action === 'search') {
        if (remainingSearches > 0 && this.scheduleSearch(task, next.query)) {
          // 有补查空间时保留现有候选。候选已满时保留最相关的三件，再补新证据。
          this.makeRoom(task, view);
          continue;
        }
        if (!task.failure) task.notices.push(remainingSearches === 0
          ? '已达到本轮查询范围，以下按已取得的资料整理。' : '没有可继续的搜索范围，以下按已取得的资料整理。');
      }
      return this.publish(task, view, next.action === 'ask' && !task.failure ? next.question : null);
    }
  }

  publish(task, view, question) {
    this.lastPlan = task.plan;
    this.lastProducts = task.products;
    this.lastCachedSearch = task.cachedSearch === true;
    this.lastSearches = task.searches.slice(-6);
    this.lastSeen = [...task.seen].slice(-300);
    this.lastDirect = task.direct;
    if (question) {
      this.update({ view: view && { ...view, recommendation: null }, status: 'clarify', notice: view ? '右侧是已取得的资料，等你确认后继续。' : null });
      this.addMessage('assistant', question);
      return;
    }
    const notice = [...new Set([...task.notices, task.failure?.message].filter(Boolean))].join(' ') || null;
    if (!view) {
      this.update({ status: task.notices.length ? 'error' : 'empty', notice: notice || '本次没有找到匹配的苏宁商品。' });
      return;
    }
    this.update({ view, notice, status: 'done' });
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
