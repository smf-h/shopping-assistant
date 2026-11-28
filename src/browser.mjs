import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import lockfile from 'proper-lockfile';

export const outputDir = fileURLToPath(new URL('../data/products/', import.meta.url));
const defaultProfileRoot = fileURLToPath(new URL('../.playwright/', import.meta.url));
const platforms = new Set(['jd', 'suning', 'taobao', 'dangdang', 'apple']);

// 注入点用于本地测试和隔离的应用实例；不对 MCP 暴露目录或启动参数。
export function createBrowserLauncher({
  profileRoot = defaultProfileRoot,
  launchPersistentContext = (directory, options) => chromium.launchPersistentContext(directory, options),
} = {}) {
  return async function launchBrowser(platform, channel = 'chrome') {
    if (!platforms.has(platform)) throw new Error(`不支持的平台：${platform}`);
    const profileDir = path.resolve(profileRoot, `${platform}-profile`);
    await mkdir(profileDir, { recursive: true });
    let releaseLock;
    try {
      // 锁目录属于项目自己的资料目录，使用成熟库的心跳与进程退出清理。
      // 同步释放使“close”事件结束后下一进程即可取得目录，不留下异步解锁窗口。
      releaseLock = lockfile.lockSync(profileDir, { stale: 60_000, update: 10_000, retries: 0 });
    } catch (error) {
      if (error.code !== 'ELOCKED') throw error;
      const busy = new Error(`${platform} 的专用浏览器资料已被其他进程占用。请先关闭该平台的旧任务，再重新调用。`, { cause: error });
      busy.code = 'BROWSER_PROFILE_BUSY';
      throw busy;
    }
    let released = false;
    function unlock() {
      if (released) return;
      released = true;
      releaseLock();
    }
    let context;
    try {
      context = await launchPersistentContext(profileDir, {
        channel,
        headless: false,
        viewport: { width: 1365, height: 900 },
        locale: 'zh-CN',
        timeout: 30_000,
      });
    } catch (error) {
      unlock();
      throw error;
    }
    let closingFromCaller = false;
    let closePromise;
    context.once('close', () => { if (!closingFromCaller) unlock(); });
    const closeContext = context.close.bind(context);
    context.close = (...args) => {
      if (!closePromise) {
        closingFromCaller = true;
        closePromise = (async () => {
          try { return await closeContext(...args); }
          finally { unlock(); }
        })();
      }
      return closePromise;
    };
    return context;
  };
}

// 保留原有 openBrowser(platform, channel) 调用方式。
export const openBrowser = createBrowserLauncher();
