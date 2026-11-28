import { ShoppingAgentTools } from './agent-tools.mjs';

export function numberOption(value, fallback) {
  if (value === undefined) return fallback;
  if (!value.trim()) throw new Error('数值选项不能为空');
  return Number(value);
}

/** 命令行共用工具模块，不再各自维护浏览器采集流程。 */
export async function runCommand(method, input, { manualTimeoutSeconds = 600 } = {}) {
  if (!['searchProducts', 'getProductDetail'].includes(method)) throw new Error('不支持的命令行操作');
  if (!Number.isInteger(manualTimeoutSeconds) || manualTimeoutSeconds < 15 || manualTimeoutSeconds > 1800) {
    throw new Error('--timeout-seconds 必须为15到1800之间的整数');
  }
  const tools = new ShoppingAgentTools({ sessionTtlMs: manualTimeoutSeconds * 1000 });
  let stopping = false;
  const stop = () => {
    stopping = true;
    process.exitCode = 1;
    void tools.close().catch((error) => { process.stderr.write(error.message + '\n'); });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const deadline = Date.now() + manualTimeoutSeconds * 1000;
    let result = await tools[method](input);
    let lastStatus;
    while (result.sessionId) {
      if (stopping) throw new Error('命令已取消。');
      if (Date.now() >= deadline) throw new Error('等待人工操作超时，任务将关闭，本地登录资料保留。');
      if (result.status !== lastStatus) {
        console.log(result.status + '：' + result.message);
        console.log('请在原浏览器标签页人工操作。会话截止：' + result.expiresAt);
        lastStatus = result.status;
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
      result = await tools.resumeProductDetail({ sessionId: result.sessionId });
    }
    if (!result.data) throw new Error(result.status + '：' + result.message);
    const data = result.data;
    console.log(JSON.stringify({ apiVersion: result.apiVersion, status: result.status,
      ...(method === 'searchProducts'
        ? { query: data.query, count: data.count, filters: data.filters, pagination: data.pagination, deduplication: data.deduplication }
        : { title: data.title, price: data.price, parameterCount: data.specifications.length,
          selection: data.selection, qualityIssues: data.qualityIssues, missingFields: data.missingFields }),
      collectedAt: data.collectedAt, cache: result.cache, runtime: result.runtime, savedPath: result.savedPath,
    }, null, 2));
    return result;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await tools.close();
  }
}
