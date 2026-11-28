import { openBrowser } from './browser.mjs';

function closedError() {
  const error = new Error('浏览器池已关闭，不能启动新的浏览器任务。');
  error.code = 'BROWSER_POOL_CLOSED';
  return error;
}

/** 同平台一次出租一个页面；成功归还后复用上下文，取消时关闭整个平台浏览器。 */
export class BrowserPool {
  constructor({ launchBrowser = openBrowser, idleTimeoutMs = 120_000 } = {}) {
    if (typeof launchBrowser !== 'function') throw new TypeError('launchBrowser 必须是函数');
    if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs < 0) throw new TypeError('idleTimeoutMs 必须为非负整数');
    this.launchBrowser = launchBrowser;
    this.idleTimeoutMs = idleTimeoutMs;
    this.entries = new Map();
    this.closing = false;
    this.closePromise = null;
    this.backgroundErrors = [];
  }

  async acquire(platform) {
    if (this.closing) throw closedError();
    if (this.backgroundErrors.length) throw new AggregateError(this.backgroundErrors, '闲置浏览器关闭失败，请先结束当前工具实例。');
    if (typeof platform !== 'string' || !platform.trim()) throw new TypeError('platform 必须是非空字符串');
    let entry = this.entries.get(platform);
    const reused = Boolean(entry);
    if (entry?.inUse || entry?.isClosing || entry?.closePromise) {
      const error = new Error(`${platform} 已有浏览器任务正在执行或关闭，请等待当前任务完成。`);
      error.code = 'BROWSER_BUSY';
      throw error;
    }
    if (entry) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
      entry.inUse = true;
    } else {
      entry = { platform, inUse: true, context: null, closed: false, isClosing: false, idleTimer: null, closePromise: null, token: null };
      this.entries.set(platform, entry);
      entry.launchPromise = Promise.resolve().then(async () => {
        if (this.closing) throw closedError();
        const context = await this.launchBrowser(platform);
        entry.context = context;
        // Playwright 的 close 事件同时覆盖手动关闭和浏览器意外断开。
        context.once('close', () => this.markClosed(entry));
        return context;
      });
    }
    try {
      const context = entry.context || await entry.launchPromise;
      if (this.closing) throw closedError();
      if (entry.closed) throw new Error(`${platform} 浏览器在启动过程中已关闭，请重新发起任务。`);
      const page = context.pages().find((candidate) => !candidate.isClosed()) || await context.newPage();
      if (this.closing) throw closedError();
      const token = Symbol(platform);
      entry.token = token;
      let settled = false;
      return {
        context,
        page,
        reused,
        release: async () => {
          if (settled) return;
          settled = true;
          if (entry.token !== token || entry.closed) return;
          entry.token = null;
          entry.inUse = false;
          if (this.closing) return this.closeEntry(entry);
          entry.idleTimer = setTimeout(() => {
            entry.idleTimer = null;
            void this.closeEntry(entry).catch((error) => { this.backgroundErrors.push(error); });
          }, this.idleTimeoutMs);
          entry.idleTimer.unref();
        },
        close: async () => {
          if (settled) return;
          settled = true;
          if (entry.token !== token || entry.closed) return;
          return this.closeEntry(entry);
        },
      };
    } catch (error) {
      try { await this.closeEntry(entry); }
      catch (closeError) { throw new AggregateError([error, closeError], '取得浏览器失败，且关闭资源时发生错误。'); }
      throw error;
    }
  }

  markClosed(entry) {
    entry.closed = true;
    entry.inUse = false;
    entry.token = null;
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    // 自己发起关闭时，先等close完成；事件可能早于关闭promise到达。
    if (!entry.isClosing && this.entries.get(entry.platform) === entry) this.entries.delete(entry.platform);
  }

  closeEntry(entry) {
    if (entry.closePromise) return entry.closePromise;
    entry.isClosing = true;
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    entry.closePromise = (async () => {
      let context = entry.context;
      if (!context) {
        try { context = await entry.launchPromise; }
        catch {
          // 启动异常由 acquire 原样抛出；这里只清理未产生上下文的占用记录。
          entry.isClosing = false;
          this.markClosed(entry);
          return;
        }
      }
      if (!entry.closed) await context.close();
      entry.isClosing = false;
      this.markClosed(entry);
    })();
    return entry.closePromise;
  }

  closeAll() {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    const entries = [...this.entries.values()];
    this.closePromise = (async () => {
      const results = await Promise.allSettled(entries.map((entry) => this.closeEntry(entry)));
      const errors = results.filter((item) => item.status === 'rejected').map((item) => item.reason);
      for (const error of this.backgroundErrors) if (!errors.includes(error)) errors.push(error);
      if (errors.length) throw new AggregateError(errors, '部分浏览器资源关闭失败。');
    })();
    return this.closePromise;
  }
}
