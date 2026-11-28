import { parseArgs } from 'node:util';
import { runCommand, numberOption } from '../src/cli-runner.mjs';

const { values } = parseArgs({ options: {
  query: { type: 'string' }, platform: { type: 'string', default: 'suning' },
  page: { type: 'string', default: '1' }, limit: { type: 'string', default: '12' },
  sort: { type: 'string', default: 'relevance' },
  'min-price': { type: 'string' }, 'max-price': { type: 'string' },
  'exclude-url': { type: 'string', multiple: true },
  'cache-mode': { type: 'string', default: 'refresh' },
  'timeout-seconds': { type: 'string', default: '600' },
} });
await runCommand('searchProducts', {
  query: values.query, platform: values.platform, page: numberOption(values.page), limit: numberOption(values.limit),
  sort: values.sort, ...(values['min-price'] !== undefined ? { minPrice: numberOption(values['min-price']) } : {}),
  ...(values['max-price'] !== undefined ? { maxPrice: numberOption(values['max-price']) } : {}),
  excludeProductUrls: values['exclude-url'] || [], cacheMode: values['cache-mode'],
}, { manualTimeoutSeconds: numberOption(values['timeout-seconds']) });
