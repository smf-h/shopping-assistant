import { parseArgs } from 'node:util';
import { runCommand, numberOption } from '../src/cli-runner.mjs';

const { values } = parseArgs({ options: { url: { type: 'string' }, 'timeout-seconds': { type: 'string', default: '600' }, 'cache-mode': { type: 'string', default: 'refresh' } } });
if (!values.url) throw new Error('请提供详情链接：npm run detail -- --url "https://product.suning.com/0000000000/10809171724.html"');
await runCommand('getProductDetail', { url: values.url, cacheMode: values['cache-mode'] },
  { manualTimeoutSeconds: numberOption(values['timeout-seconds']) });
