import { ShoppingAgentTools } from './agent-tools.mjs';
import {
  classifyCards, compareProducts, demoMessages, demoView, explicitBudget, explicitPriceRange,
  fallbackPicks, needsDetailComparison, productFromCard, productFromDetail, rankCandidates, statsText, summarizeCandidates,
  validateTriagePicks, questionFor,
} from './web-products.mjs';
import { resolveProductUrl } from './sources.mjs';
import {
  BATCH_SIZE, budgetFor, initialSearchQueue, baseKey, normalizeQuery, planDirections, stopNotice,
} from './search-budget.mjs';

const isPending = result => Boolean(result.sessionId && ['needs_login_or_verification', 'not_ready', 'wrong_page'].includes(result.status));
const isSuccess = result => result.status === 'ok' || result.status === 'partial';

function conflict(message) {
  return Object.assign(new Error(message), { statusCode: 409 });
}

function sameRequest(left, right) {
  return normalizeQuery(left.query).toLowerCase() === normalizeQuery(right.query).toLowerCase()
    && (left.sort ?? 'relevance') === (right.sort ?? 'relevance') && left.page === right.page
    && (left.minPrice ?? null) === (right.minPrice ?? null) && (left.maxPrice ?? null) === (right.maxPrice ?? null);
}

function requirementTerms(plan) {
  return (plan.requirements ?? []).map(term => String(term).replace(/^(?:必须|需要|要求)/, '').slice(0, 6)).filter(Boolean);
}

export class ShoppingWebSession {
  constructor({ ai = null, tools = new ShoppingAgentTools(), budget = null, deadlineMs = null, now = Date.now, store = null } = {}) {
    this.ai = ai;
    this.tools = tools;
    this.budgetOverride = budget;
    this.deadlineMs = deadlineMs;
    this.now = now;
    this.store = store;
    this.ready = !store;
    this.restored = false;
    this.revision = 0;
    this.resetFields();
    this.mode = null;
    this.status = 'idle';
    this.messages = [];
    this.view = null;
    this.notice = null;
    this.stats = null;
    this.clarifyOptions = [];
  }

  snapshot() {
    return { revision: this.revision, aiReady: Boolean(this.ai), mode: this.mode, status: this.status,
      messages: this.messages, view: this.view, notice: this.notice, stats: this.stats,
      options: this.clarifyOptions, persistence: this.persistence(),
      pending: this.pending ? {
        targetUrl: this.pending.result.targetUrl, expiresAt: this.pending.result.expiresAt, status: this.pending.result.status,
      } : null };
  }

  persistence() {
    return this.store ? { enabled: true, restored: this.restored, savedAt: this.store.savedAt,
      error: this.store.lastError?.message ?? null } : { enabled: false, restored: false, savedAt: null, error: null };
  }

  update(patch) {
    Object.assign(this, patch);
    this.revision += 1;
    this.schedulePersistence();
  }

  /** 把当前可公开状态和追问所需的私有上下文写入本机记录；浏览器待操作会话不跨进程。 */
  persistedState() {
    return {
      revision: this.revision, mode: this.mode, status: this.status, messages: this.messages,
      view: this.view, notice: this.notice, stats: this.stats, clarifyOptions: this.clarifyOptions,
      demoCategory: this.demoCategory ?? null, lastPlan: this.lastPlan,
      lastProducts: this.lastProducts, lastCards: this.lastCards,
      lastCursor: this.lastCursor, lastCachedSearch: this.lastCachedSearch,
      lastSearches: this.lastSearches, lastSeen: this.lastSeen,
      lastDirect: this.lastDirect, lastStats: this.lastStats,
    };
  }

  schedulePersistence() {
    if (!this.store || !this.ready) return;
    this.store.schedule(this.persistedState());
  }

  async flush() {
    await this.store?.flush();
  }

  /** 读取上次保存的会话；只恢复业务资料，不复活已退出的浏览器任务。 */
  async restore() {
    if (!this.store) return false;
    this.ready = false;
    try {
      const record = await this.store.load();
      if (!record) return false;
      this.applyPersisted(record.state);
      this.restored = true;
      return true;
    } catch (error) {
      this.store.report(error);
      return false;
    } finally {
      this.ready = true;
    }
  }

  applyPersisted(state) {
    this.revision = state.revision;
    this.mode = state.mode;
    this.status = state.status;
    this.messages = state.messages;
    this.view = state.view;
    this.notice = state.notice;
    this.stats = state.stats;
    this.clarifyOptions = state.clarifyOptions;
    this.demoCategory = state.demoCategory;
    this.lastPlan = state.lastPlan;
    this.lastProducts = state.lastProducts;
    this.lastCards = state.lastCards;
    this.lastCursor = state.lastCursor;
    this.lastCachedSearch = state.lastCachedSearch;
    this.lastSearches = state.lastSearches;
    this.lastSeen = state.lastSeen;
    this.lastDirect = state.lastDirect;
    this.lastStats = state.lastStats;
    this.pending = null;
    this.work = null;
    this.closingPending = false;
    if (state.status === 'working' || state.status === 'waiting_browser') {
      this.status = 'interrupted';
      this.clarifyOptions = [];
      this.notice = '上次查询在服务停止时中断。已取得的对话和商品资料已保留；浏览器里的待操作任务已失效，请重新发起查询。';
    }
  }

  addMessage(role, content) {
    this.update({ messages: [...this.messages, { role, content }].slice(-24) });
  }

  resetFields() {
    this.lastPlan = null;
    this.lastProducts = [];
    this.lastCards = [];
    this.lastCursor = {};
    this.lastCachedSearch = false;
    this.lastSearches = [];
    this.lastSeen = [];
    this.lastDirect = false;
    this.lastStats = null;
    this.demoCategory = null;
    this.pending = null;
    this.work = null;
    this.closingPending = false;
  }

  /** 新一轮选购从空状态开始，但先不删除本机记录，避免与紧随其后的保存互相覆盖。 */
  prepareTurn() {
    this.resetFields();
    this.update({ mode: null, status: 'idle', messages: [], view: null, notice: null, stats: null, clarifyOptions: [] });
  }

  clear() {
    this.prepareTurn();
    if (!this.store) return Promise.resolve();
    return this.store.clear().catch(error => this.store.report(error));
  }

  async reset() {
    await this.cancel();
    await this.clear();
  }

  demo(category) {
    this.assertAvailable();
    this.prepareTurn();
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

  budgetForPlan(plan, { direct = false } = {}) {
    const override = typeof this.budgetOverride === 'string' ? { tier: this.budgetOverride } : this.budgetOverride ?? {};
    const preset = budgetFor(plan, { ...override, deadlineMs: this.deadlineMs ?? override.deadlineMs ?? null });
    return direct ? { ...preset, maxSearches: 0, maxDetails: 1 } : preset;
  }

  async planAndCollect(content, signal) {
    const proposed = await this.ai.plan({
      latestRequest: content, conversation: this.messages.slice(-10, -1), previousPlan: this.lastPlan,
      availableCandidates: this.lastProducts.length,
    }, signal);
    const range = explicitPriceRange(content);
    const plan = {
      ...proposed,
      minPrice: range ? range.minPrice : proposed.minPrice ?? null,
      maxPrice: range ? range.maxPrice : explicitBudget(content) ?? proposed.maxPrice ?? null,
      directions: planDirections(proposed),
    };
    if (!plan.query && plan.directions.length) plan.query = plan.directions[0].query;
    signal.throwIfAborted();
    this.clarifyOptions = plan.action === 'ask' ? plan.options ?? [] : [];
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
    const task = this.createTask({ plan, request: content, link, followUp });
    if (!followUp) {
      this.lastPlan = plan;
      this.lastProducts = [];
      this.lastCards = [];
      this.lastCursor = {};
      this.lastCachedSearch = false;
      this.lastSearches = [];
      this.lastSeen = [];
      this.lastDirect = task.direct;
      this.lastStats = null;
      this.stats = null;
      this.update({ view: null });
      if (!link && !this.scheduleInitial(task)) throw new Error('本轮未得到有效的苏宁商品关键词。');
    } else if (plan.action === 'more' || !task.products.length) {
      this.scheduleInitial(task);
    }
    await this.collect(task, signal);
  }

  createTask({ plan, request, link, followUp }) {
    const directUrl = link ? resolveProductUrl(link).url : null;
    const products = followUp ? [...this.lastProducts] : [];
    const cards = followUp ? [...this.lastCards].slice(-360) : [];
    const productsByUrl = new Map(products.map(product => [product.url, product]));
    const readUrls = new Set(products.map(product => product.url));
    const seen = new Set([...(followUp ? this.lastSeen : []), ...cards.map(card => card.url), ...readUrls]);
    const carried = followUp ? [...this.lastSearches] : [];
    return {
      plan, request, direct: Boolean(link), directUrl,
      budget: this.budgetForPlan(plan, { direct: Boolean(link) }),
      cards, cardIndex: new Map(cards.map(card => [card.url, card])),
      products, productsByUrl, readUrls, seen,
      cursor: followUp ? { ...this.lastCursor } : {},
      searches: carried, searchCount: 0, pages: {},
      queue: [], pendingRequest: null,
      triageDone: false, picks: [], triagedUrls: [],
      detailsRead: 0, detailsReceived: 0, batches: 0, countedBatches: 0, zeroNewBatches: 0, qualified: new Set(),
      notices: [], failure: null, stopReason: null,
      cachedSearch: followUp && this.lastCachedSearch,
      startedAt: this.now(), batch: null, pendingKind: null,
    };
  }

  deadlineReached(task) {
    return this.remainingMs(task) <= 0;
  }

  remainingMs(task) {
    return task.budget.deadlineMs - (this.now() - task.startedAt);
  }

  browserTimeout(task, maximum) {
    const remaining = this.remainingMs(task);
    if (remaining >= 1000) return Math.min(maximum, remaining);
    task.stopReason ||= 'deadline';
    return null;
  }

  scheduleInitial(task) {
    task.queue.push(...initialSearchQueue(task.plan, task.cursor));
    return task.queue.length > 0;
  }

  scheduleSearch(task, query) {
    const term = normalizeQuery(query);
    if (!term || /https?:\/\//i.test(term)) return false;
    if (task.searchCount + task.queue.length >= task.budget.maxSearches) return false;
    const request = { query: term, sort: 'relevance', page: null,
      minPrice: task.plan.minPrice ?? null, maxPrice: task.plan.maxPrice ?? null };
    const key = baseKey(request);
    const cursor = task.cursor[key];
    const page = cursor === 'done' ? null : Number.isInteger(cursor) && cursor > 0 ? cursor : 1;
    if (page === null) return false;
    request.page = page;
    if (task.searches.some(entry => sameRequest(entry, request))) return false;
    if (task.queue.some(entry => sameRequest(entry, request))) return false;
    task.queue.push(request);
    return true;
  }

  addCards(task, products, request) {
    let added = 0;
    for (const card of products ?? []) {
      let target;
      try { target = resolveProductUrl(card.productUrl); } catch { continue; }
      if (target.platform !== 'suning') continue;
      if (task.cardIndex.has(target.url) || task.readUrls.has(target.url)) continue;
      if (task.cards.length >= task.budget.maxCards) break;
      const record = { ...card, url: target.url, productUrl: target.url, query: request.query, sort: request.sort, page: request.page };
      task.cards.push(record);
      task.cardIndex.set(record.url, record);
      task.seen.add(record.url);
      added += 1;
    }
    return added;
  }

  async searchPhase(task, signal, resumed = null) {
    for (;;) {
      signal.throwIfAborted();
      if (task.failure) return;
      if (task.searchCount >= task.budget.maxSearches) return;
      const timeoutMs = resumed ? null : this.browserTimeout(task, 25_000);
      if (!resumed && timeoutMs === null) return;
      let request;
      if (resumed) {
        request = task.pendingRequest;
        task.pendingRequest = null;
      } else {
        if (!task.queue.length) return;
        request = task.queue.shift();
      }
      this.update({ notice: task.searchCount
        ? `正在补查「${request.query}」第 ${request.page} 页（剩余 ${task.budget.maxSearches - task.searchCount} 次）…`
        : `正在苏宁搜索「${request.query}」第 ${request.page} 页…` });
      let search;
      try {
        search = resumed ?? await this.tools.searchProducts({
          query: request.query, page: request.page, limit: task.budget.limit, sort: request.sort, platform: 'suning',
          ...(request.minPrice == null ? {} : { minPrice: request.minPrice }),
          ...(request.maxPrice == null ? {} : { maxPrice: request.maxPrice }),
          excludeProductUrls: [...task.seen].slice(-300), timeoutMs,
        }, { signal });
      } catch (error) {
        if (signal.aborted || (!task.cards.length && !task.products.length)) throw error;
        task.failure = { status: 'error', message: `后续查询未完成：${error.message}` };
        task.stopReason ||= 'source';
        return;
      }
      resumed = null;
      if (signal.aborted && isPending(search)) await this.tools.closeSession({ sessionId: search.sessionId });
      signal.throwIfAborted();
      if (isPending(search)) {
        task.pendingRequest = request;
        this.waitForBrowser(task, search, 'search');
        return;
      }
      task.searchCount += 1;
      const key = baseKey(request);
      if (isSuccess(search)) {
        task.cachedSearch ||= search.cache?.hit === true;
        const added = this.addCards(task, search.data.products, request);
        const pagination = search.data.pagination;
        const nextPage = pagination?.hasNextPage === true && Number.isInteger(pagination.nextPage)
          && pagination.nextPage > request.page && pagination.nextPage <= 100 ? pagination.nextPage : null;
        task.cursor[key] = nextPage ?? 'done';
        task.pages[key] = (task.pages[key] ?? 0) + 1;
        if (nextPage && task.pages[key] < task.budget.pagesPerDirection) task.queue.push({ ...request, page: nextPage });
        task.searches.push({ query: request.query, sort: request.sort, page: request.page,
          minPrice: request.minPrice, maxPrice: request.maxPrice,
          received: search.data.products.length, added, nextPage });
      } else {
        task.cursor[key] = 'done';
        task.searches.push({ query: request.query, sort: request.sort, page: request.page,
          minPrice: request.minPrice, maxPrice: request.maxPrice, received: 0, added: 0, nextPage: null });
        if (['blocked', 'expired', 'cancelled'].includes(search.status)) {
          task.failure = search;
          task.stopReason ||= 'source';
          return;
        }
        if (search.status !== 'empty') task.notices.push(search.message || '本次列表查询未取得商品。');
      }
    }
  }

  unreadCards(task) {
    return task.cards.filter(card => !task.readUrls.has(card.url));
  }

  unresolvedGaps(task) {
    const terms = requirementTerms(task.plan);
    if (!terms.length) return [];
    const resolved = new Set();
    for (const product of task.products) {
      (product.checks ?? []).forEach((result, index) => { if (result === 'yes' || result === 'no') resolved.add(index); });
    }
    return terms.filter((term, index) => !resolved.has(index));
  }

  nextPicks(task) {
    const remaining = task.budget.maxDetails - task.detailsRead;
    if (remaining <= 0) return [];
    const compareDetails = needsDetailComparison(task.plan);
    // 只要求品类和价格时，读一件详情复核，列表候选单独标记。
    if (!compareDetails && task.products.length) return [];
    const size = Math.min(compareDetails ? BATCH_SIZE : 1, remaining);
    if (task.directUrl && !task.readUrls.has(task.directUrl)) {
      return [{ url: task.directUrl, question: questionFor({ title: task.plan.query }, task.plan), why: '用户指定商品' }];
    }
    const picks = task.picks.filter(pick => !task.readUrls.has(pick.url)).slice(0, size);
    if (picks.length === size) return picks;
    const selected = new Set(picks.map(pick => pick.url));
    const unread = this.unreadCards(task).filter(card => !selected.has(card.url));
    const classified = classifyCards(task.plan, unread);
    const pool = [...classified.b, ...classified.c];
    const gaps = this.unresolvedGaps(task);
    const extra = rankCandidates(pool, task.plan, { limit: size - picks.length, gaps })
      .map((card, index) => ({ url: card.url, question: questionFor(card, task.plan, index), why: '按证据缺口补详情' }));
    return [...picks, ...extra];
  }

  async triageStep(task, signal) {
    task.triageDone = true;
    const unread = this.unreadCards(task);
    if (!unread.length) return;
    const classified = classifyCards(task.plan, unread);
    const window = rankCandidates([...classified.b, ...classified.c], task.plan,
      { limit: task.budget.windowSize, gaps: this.unresolvedGaps(task) });
    if (!window.length) return;
    task.triagedUrls = window.map(card => card.url);
    const batchSize = needsDetailComparison(task.plan) ? BATCH_SIZE : 1;
    if (!this.ai?.triage) {
      task.picks = fallbackPicks(window, task.plan, batchSize);
      return;
    }
    const remaining = this.remainingMs(task);
    if (remaining <= 0) return;
    const timeLimit = AbortSignal.timeout(remaining);
    try {
      const result = await this.ai.triage({ request: task.request, concern: task.plan, candidates: summarizeCandidates(window) },
        AbortSignal.any([signal, timeLimit]));
      signal.throwIfAborted();
      const picks = validateTriagePicks(result.picks, window);
      if (picks.length) {
        task.picks = picks;
      } else {
        task.notices.push('模型粗选没有给出可用的候选引用，已按规则顺序继续。');
        task.picks = fallbackPicks(window, task.plan, batchSize);
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      if (timeLimit.aborted) {
        task.stopReason ||= 'deadline';
        return;
      }
      task.notices.push('模型粗选失败，已按规则顺序继续。');
      task.picks = fallbackPicks(window, task.plan, batchSize);
    }
  }

  async readDetailBatch(task, picks, signal, resumed = null) {
    const batch = task.batch ?? { picks, cursor: 0 };
    task.batch = batch;
    let pendingResult = resumed;
    while (batch.cursor < batch.picks.length) {
      const timeoutMs = pendingResult ? null : this.browserTimeout(task, 25_000);
      if (!pendingResult && timeoutMs === null) return 'deadline';
      const pick = batch.picks[batch.cursor];
      this.update({ notice: `正在读取商品详情 ${task.detailsRead + 1} / ${task.budget.maxDetails}…` });
      let result;
      try {
        result = pendingResult ?? await this.tools.getProductDetail({ url: pick.url, timeoutMs }, { signal });
      } catch (error) {
        if (signal.aborted || (!task.products.length && !task.cards.length)) throw error;
        task.failure = { status: 'error', message: `后续详情未读完：${error.message}` };
        task.stopReason ||= 'source';
        return 'failed';
      }
      pendingResult = null;
      if (signal.aborted && isPending(result)) await this.tools.closeSession({ sessionId: result.sessionId });
      signal.throwIfAborted();
      if (isPending(result)) {
        this.waitForBrowser(task, result, 'detail');
        return 'pending';
      }
      batch.cursor += 1;
      task.detailsRead += 1;
      task.readUrls.add(pick.url);
      if (isSuccess(result)) {
        const product = productFromDetail(result.data, { cached: result.cache?.hit });
        product.question = pick.question;
        product.why = pick.why ?? '';
        product.evidence = 'detail';
        task.products.push(product);
        task.detailsReceived += 1;
        task.productsByUrl.set(product.url, product);
        task.seen.add(product.url);
      } else {
        task.notices.push(result.message || '一件商品详情未取得。');
        if (['blocked', 'expired', 'cancelled'].includes(result.status)) {
          task.failure = result;
          task.stopReason ||= 'source';
          return 'failed';
        }
      }
    }
    task.batch = null;
    task.batches += 1;
    return 'ok';
  }

  async detailPhase(task, signal, resumed = null) {
    for (;;) {
      signal.throwIfAborted();
      if (!resumed && (this.deadlineReached(task) || task.stopReason === 'deadline')) return this.evaluateAndAct(task, signal);
      if (task.failure) {
        if (task.products.length) return this.evaluateAndAct(task, signal);
        const { b, c } = classifyCards(task.plan, task.cards);
        const candidates = [...b, ...c].slice(0, 3).map(card => productFromCard(card, { cached: task.cachedSearch }));
        const view = candidates.length ? this.fallbackView(task, '来源受限，以下商品只核对了列表，详情和选购条件待核实。', candidates) : null;
        return this.publish(task, view);
      }
      if (!task.triageDone && this.unreadCards(task).length) {
        await this.triageStep(task, signal);
        if (this.pending) return 'pending';
      }
      const picks = task.batch?.picks ?? this.nextPicks(task);
      if (!picks.length || task.detailsRead >= task.budget.maxDetails) {
        return this.evaluateAndAct(task, signal);
      }
      const read = await this.readDetailBatch(task, picks, signal, resumed);
      resumed = null;
      if (this.pending) return 'pending';
      if (read === 'deadline') continue;
      if (read === 'failed') {
        if (!task.products.length) return this.evaluateAndAct(task, signal);
        task.stopReason ||= 'source';
        return this.publish(task, this.fallbackView(task));
      }
      const outcome = await this.evaluateAndAct(task, signal);
      if (outcome !== 'detail') return outcome;
    }
  }

  async evaluateAndAct(task, signal) {
    if (this.deadlineReached(task) || task.stopReason === 'deadline') {
      task.stopReason ||= 'deadline';
      return this.publish(task, task.products.length ? this.fallbackView(task, '已达到执行时限，以下是已读取的商品资料。') : null);
    }
    const remainingSearches = task.direct ? 0 : Math.max(0, task.budget.maxSearches - task.searchCount);
    const remainingDetails = Math.max(0, task.budget.maxDetails - task.detailsRead);
    this.update({ notice: task.products.length
      ? `已取得 ${task.products.length} 件商品资料，正在判断下一步…`
      : task.cards.length ? `已取得 ${task.cards.length} 张候选卡片，正在判断下一步…` : '本批未取得商品资料，正在判断是否需要调整搜索…' });
    const timeLimit = AbortSignal.timeout(this.remainingMs(task));
    const assessment = await this.ai.compare({
      concern: task.plan, latestRequest: task.request,
      remainingSearches, remainingDetails,
      cards: task.cards.length, detailsRead: task.detailsRead,
      searches: task.searches.slice(-8),
      products: task.products.map(product => ({
        ref: product.sku, title: product.title, price: product.priceLabel,
        shopName: product.shopName ?? null, evidence: product.evidence,
        question: product.question ?? null, specifications: product.specifications,
      })),
    }, AbortSignal.any([signal, timeLimit])).catch(error => {
      if (signal.aborted) throw error;
      if (timeLimit.aborted) {
        task.stopReason ||= 'deadline';
        return null;
      }
      // 模型判断失败不丢弃已读证据：保留资料与真实原因。
      task.notices.push(`模型判断失败：${error.message}`);
      task.stopReason ||= 'model';
      return null;
    });
    signal.throwIfAborted();
    if (!assessment) {
      const explanation = task.stopReason === 'deadline' ? '已达到执行时限' : '模型判断失败';
      return this.publish(task, task.products.length
        ? this.fallbackView(task, `${explanation}，以下是已读取的商品资料。`) : null);
    }
    let cardProducts = [];
    if (task.products.length && !needsDetailComparison(task.plan)) {
      const classified = classifyCards(task.plan, this.unreadCards(task));
      cardProducts = classified.b.map(card => productFromCard(card, { cached: task.cachedSearch })).slice(0, 6);
    }
    const view = task.products.length
      ? compareProducts(task.plan, task.products, assessment, { cachedSearch: task.cachedSearch, cardProducts })
      : null;
    if (view) {
      for (const match of view.matches ?? []) {
        const product = task.products.find(item => item.url === match.id);
        if (!product) continue;
        product.answer = match.answer;
        product.match = match.match;
        product.checks = match.checks;
      }
      const confirmed = view.matches.filter(match => match.match === 'eligible' && match.evidence === 'detail');
      if (task.batches > task.countedBatches) {
        task.countedBatches = task.batches;
        const added = confirmed.some(match => !task.qualified.has(match.id));
        task.zeroNewBatches = added ? 0 : task.zeroNewBatches + 1;
      }
      task.qualified = new Set(confirmed.map(match => match.id));
    }
    const qualified = task.qualified.size;
    const listed = view?.products.filter(product => product.evidence === 'card').length ?? 0;
    if (!task.stopReason) {
      if (qualified >= task.budget.targetQualified) task.stopReason = 'target';
      else if (qualified + listed >= task.budget.targetQualified) task.stopReason = 'listing_target';
      else if (task.zeroNewBatches >= 2) task.stopReason = 'zero_new';
      else if (remainingSearches === 0 && remainingDetails === 0) task.stopReason = 'budget';
    }
    if (this.deadlineReached(task)) task.stopReason ||= 'deadline';
    if (task.stopReason) {
      // 停止取数不等于拒绝追问：用户取舍仍然是四路动作之一。
      if (assessment.next.action === 'ask') return this.publish(task, view, assessment.next.question, assessment.next.options);
      await this.enrichFinalists(task, view, signal);
      return this.publish(task, view);
    }

    const next = assessment.next;
    if (next.action === 'ask') return this.publish(task, view, next.question, next.options);
    if (next.action === 'search') {
      if (remainingSearches > 0 && this.scheduleSearch(task, next.query)) return 'search';
      task.notices.push(remainingSearches === 0
        ? '已达到本轮列表查询额度，以下按已取得的资料整理。' : '没有可继续的搜索范围，以下按已取得的资料整理。');
    } else if (next.action === 'detail') {
      if (remainingDetails > 0 && this.nextPicks(task).length) return 'detail';
      task.notices.push('详情额度或未读候选已用完，以下按已核实的资料整理。');
    }
    if (task.plan.requirements.length && remainingDetails > 0 && this.nextPicks(task).length) return 'detail';
    await this.enrichFinalists(task, view, signal);
    task.stopReason ||= 'model';
    return this.publish(task, view);
  }

  /** 入围款评论取样与逐规格核对：只补充证据，不改变合格判定。 */
  async enrichFinalists(task, view, signal) {
    if (task.failure || task.enriched || !view?.products?.length) return;
    task.enriched = true;
    // 补充证据不能突破整轮执行时限。
    if (this.deadlineReached(task)) return;
    const finalists = view.products.filter(product => product.evidence === 'detail');
    if (typeof this.tools.getProductReviews === 'function') {
      for (const product of finalists.slice(0, task.budget.maxReviews ?? 0)) {
        const timeoutMs = this.browserTimeout(task, 20_000);
        if (timeoutMs === null) return;
        this.update({ notice: `正在取样 ${product.name} 的评论…` });
        let result;
        try {
          result = await this.tools.getProductReviews({ url: product.url, page: 1, limit: 10,
            scope: 'current_product', timeoutMs }, { signal });
        } catch (error) {
          if (signal.aborted) throw error;
          task.notices.push(`${product.name} 的评论未取得：${error.message}`);
          continue;
        }
        if (isPending(result)) {
          await this.tools.closeSession({ sessionId: result.sessionId });
          signal.throwIfAborted();
          task.notices.push(`${product.name} 的评论需要人工登录，本轮跳过。`);
          continue;
        }
        signal.throwIfAborted();
        if (result.status === 'blocked') {
          task.failure = result;
          task.stopReason = 'source';
          return;
        }
        if (!isSuccess(result)) {
          task.notices.push(`${product.name} 的评论未取得${result.message ? `：${result.message}` : '。'}`);
          continue;
        }
        const page = result.data.pagination;
        product.reviewSample = { page: page.page, scope: result.data.scope, returned: result.data.items.length,
          loaded: page.loadedCount, hasNextPage: page.hasNextPage, totalCount: result.data.summary.totalCount };
        task.reviewsRead = (task.reviewsRead ?? 0) + 1;
        task.notices.push(`${product.name} 取样评论 ${result.data.items.length} 条（第 ${page.page} 页），不代表全部历史评论。`);
      }
    }
    if (typeof this.tools.getProductVariants === 'function') {
      const ambiguous = finalists.filter(product => product.price.kind !== 'exact')
        .slice(0, task.budget.maxVariants ?? 0);
      for (const product of ambiguous) {
        const timeoutMs = this.browserTimeout(task, 20_000);
        if (timeoutMs === null) return;
        this.update({ notice: `正在核对 ${product.name} 的逐规格价格与可售状态…` });
        let result;
        try {
          result = await this.tools.getProductVariants({ url: product.url, limit: 10, timeoutMs }, { signal });
        } catch (error) {
          if (signal.aborted) throw error;
          task.notices.push(`${product.name} 的逐规格信息未取得：${error.message}`);
          continue;
        }
        if (isPending(result)) await this.tools.closeSession({ sessionId: result.sessionId });
        signal.throwIfAborted();
        if (result.status === 'blocked') {
          task.failure = result;
          task.stopReason = 'source';
          return;
        }
        if (!isSuccess(result)) {
          task.notices.push(`${product.name} 的逐规格信息未取得。`);
          continue;
        }
        const variants = result.data.variants;
        product.variantCheck = {
          checked: variants.filter(variant => variant.source !== 'option_restriction').length,
          inStock: variants.filter(variant => variant.availability.status === 'in_stock').length,
          coverage: result.data.coverage,
        };
        task.notices.push(`${product.name} 核对 ${product.variantCheck.checked} 个规格的可售状态，覆盖范围见逐规格结果。`);
      }
    }
  }


  fallbackView(task, recommendation = '详情读取中断，以下是已取得的商品资料。', products = task.products.slice(0, 3)) {
    return { title: task.plan.query || '选购结果', products, dimensions: [],
      recommendation,
      note: '来源受限、读取中断或判断失败，覆盖范围以实际取到的商品为准。',
      cached: products.some(product => product.cached) };
  }

  async collect(task, signal, resumed = null) {
    let resumedSearch = resumed?.kind === 'search' ? resumed.result : null;
    let resumedDetail = resumed?.kind === 'detail' ? resumed.result : null;
    for (;;) {
      signal.throwIfAborted();
      await this.searchPhase(task, signal, resumedSearch);
      resumedSearch = null;
      if (this.pending) return;
      if (task.failure && !task.cards.length && !task.products.length) return this.finishWithoutResult(task.failure);
      const outcome = await this.detailPhase(task, signal, resumedDetail);
      resumedDetail = null;
      if (this.pending) return;
      if (outcome === 'search') continue;
      return;
    }
  }

  publish(task, view, question = null, options = []) {
    const stats = {
      cards: task.cards.length, details: task.detailsReceived, searches: task.searchCount,
      eligible: task.qualified.size, selected: view?.products?.length ?? 0,
      cardOnly: view?.products.filter(product => product.evidence === 'card').length ?? 0,
      reviews: task.reviewsRead ?? 0,
      stopReason: question ? 'clarify' : task.stopReason ?? 'model',
    };
    const summary = statsText(stats);
    const stop = question ? '' : task.stopReason ? stopNotice(task.stopReason) : '';
    if (view) view = { ...view, stats, ...(stop ? { stopText: stop } : {}) };
    this.lastPlan = task.plan;
    this.lastProducts = task.products;
    this.lastCards = task.cards;
    this.lastCachedSearch = task.cachedSearch === true;
    this.lastSearches = task.searches.slice(-12);
    this.lastSeen = [...task.seen].slice(-300);
    this.lastCursor = { ...task.cursor };
    this.lastDirect = task.direct;
    this.lastStats = stats;
    this.clarifyOptions = question ? options ?? [] : [];
    if (question) {
      this.update({ view: view && { ...view, recommendation: null }, status: 'clarify', stats,
        notice: view ? `右侧是已取得的资料，等你确认后继续。${summary ? ` ${summary}` : ''}` : (summary || '需要你确认一个取舍，回答后继续。') });
      this.addMessage('assistant', question);
      return;
    }
    const notice = [...new Set([...task.notices, task.failure?.message, summary, stop].filter(Boolean))].join(' ') || null;
    if (!view) {
      const failureStatus = task.failure?.status;
      const status = failureStatus && !['empty'].includes(failureStatus)
        ? ['blocked', 'cancelled'].includes(failureStatus) ? failureStatus : 'error' : 'empty';
      this.update({ status, stats, notice: notice || '本次没有找到匹配的苏宁商品。' });
      return;
    }
    this.update({ view, notice, status: 'done', stats });
    this.addMessage('assistant', view.recommendation);
  }

  waitForBrowser(task, result, kind) {
    task.pendingKind = kind;
    this.pending = { task, result };
    this.update({ status: 'waiting_browser', notice: `${result.message} 请在已打开的苏宁浏览器完成操作，再点继续。` });
  }

  finishWithoutResult(result) {
    const status = ['blocked', 'empty', 'cancelled'].includes(result.status) ? result.status : 'error';
    this.stats = null;
    this.update({ status, notice: result.message || '本次未取得商品资料。' });
  }

  resume() {
    if (this.work || this.closingPending || !this.pending) throw conflict('当前没有可继续的浏览器任务。');
    const { task, result } = this.pending;
    const kind = task.pendingKind;
    this.pending = null;
    this.run('正在继续读取苏宁商品…', async signal => {
      const continued = await this.tools.resumeProductDetail({ sessionId: result.sessionId }, { signal });
      if (signal.aborted && isPending(continued)) await this.tools.closeSession({ sessionId: continued.sessionId });
      signal.throwIfAborted();
      await this.collect(task, signal, { kind, result: continued });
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
      } finally {
        this.closingPending = false;
      }
    }
  }

  async close() {
    const interrupted = Boolean(this.work || this.pending);
    try { await this.cancel(); }
    finally {
      if (interrupted) {
        this.update({ status: 'interrupted', clarifyOptions: [],
          notice: '服务已停止，本次查询中断。已取得的对话和商品资料已保留；浏览器任务已失效，请重新发起查询。' });
      }
      try { await this.flush(); }
      finally { await this.tools.close(); }
    }
  }
}
