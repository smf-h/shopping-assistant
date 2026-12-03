import express from 'express';
import { loadEnvFile } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { ShoppingWebSession } from './web-session.mjs';
import { SessionStore } from './session-store.mjs';
import { createDeepSeek } from './deepseek.mjs';

const envPath = fileURLToPath(new URL('../.env.local', import.meta.url));
const webDirectory = fileURLToPath(new URL('../web/', import.meta.url));
const Message = z.object({ message: z.string().trim().min(1).max(1200) }).strict();
const Demo = z.object({ category: z.enum(['mouse', 'kettle']) }).strict();

export function createWebApp(session = new ShoppingWebSession()) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const host = req.get('host');
    if (!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host ?? '')) {
      res.status(403).json({ error: '请通过本机地址访问选物。' });
      return;
    }
    const origin = req.get('origin');
    if (req.method === 'POST' && origin && origin !== `http://${host}`) {
      res.status(403).json({ error: '请求来源与本机页面不一致。' });
      return;
    }
    res.set({ 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' https://*.suning.cn https://*.suning.com; frame-ancestors 'none'; form-action 'self'" });
    next();
  });
  app.use('/api', express.json({ limit: '16kb' }), (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.get('/api/state', (_req, res) => res.json(session.snapshot()));
  app.post('/api/demo', async (req, res) => {
    await session.demo(Demo.parse(req.body).category);
    res.json(session.snapshot());
  });
  app.post('/api/message', async (req, res) => {
    await session.message(Message.parse(req.body).message);
    res.json(session.snapshot());
  });
  app.post('/api/reset', async (_req, res) => {
    await session.reset();
    res.json(session.snapshot());
  });
  app.post('/api/resume', (_req, res) => {
    session.resume();
    res.status(202).json(session.snapshot());
  });
  app.post('/api/cancel', async (_req, res) => {
    await session.cancel();
    res.json(session.snapshot());
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在。' }));
  app.use(express.static(webDirectory));
  app.use((error, _req, res, _next) => {
    if (error instanceof z.ZodError || error.status === 400 || error.status === 413) {
      res.status(400).json({ error: '请求内容不正确，请检查输入长度与内容。' });
      return;
    }
    res.status(error.statusCode ?? 500).json({ error: error.message });
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { loadEnvFile(envPath); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const port = z.coerce.number().int().min(1).max(65535).parse(process.env.SHOPPING_WEB_PORT ?? 4173);
  const budget = process.env.SHOPPING_SEARCH_BUDGET ? z.enum(['low', 'regular', 'ample']).parse(process.env.SHOPPING_SEARCH_BUDGET) : null;
  const deadlineMs = process.env.SHOPPING_SEARCH_DEADLINE_MS
    ? z.coerce.number().int().min(10_000).max(600_000).parse(process.env.SHOPPING_SEARCH_DEADLINE_MS) : null;
  const store = new SessionStore({
    ...(process.env.SHOPPING_SESSION_FILE ? { file: process.env.SHOPPING_SESSION_FILE } : {}),
    onError: error => console.error(`选购记录读写失败：${error.message}`),
  });
  const session = new ShoppingWebSession({ ai: createDeepSeek(), budget, deadlineMs, store });
  if (await session.restore()) console.log('已恢复上次选购记录。');
  const server = createWebApp(session).listen(port, '127.0.0.1', () => console.log(`选物已启动：http://127.0.0.1:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    server.close();
    session.close().catch(error => { console.error(error.message); process.exitCode = 1; });
  });
}
