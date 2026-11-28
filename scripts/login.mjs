import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { parseArgs } from 'node:util';
import { openBrowser } from '../src/browser.mjs';

const { values } = parseArgs({ options: { platform: { type: 'string', default: 'jd' } } });
const homeUrls = { jd: 'https://www.jd.com/', suning: 'https://www.suning.com/', taobao: 'https://www.taobao.com/', dangdang: 'https://www.dangdang.com/' };
if (!Object.hasOwn(homeUrls, values.platform)) throw new Error('--platform 仅支持 jd、suning、taobao 或 dangdang');
const context = await openBrowser(values.platform);
const rl = readline.createInterface({ input: stdin, output: stdout });
try {
  const page = context.pages()[0] || await context.newPage();
  await page.goto(homeUrls[values.platform], { waitUntil: 'domcontentloaded', timeout: 45_000 });
  console.log('请在打开的专用浏览器中人工登录。账号密码和验证码只在网站内输入。');
  await rl.question('操作完成后，回到此终端按 Enter 关闭浏览器并保留本地会话：');
  console.log('浏览器资料已保存在本项目的 .playwright/ 下；实际登录是否有效以搜索页为准。');
} finally {
  rl.close();
  await context.close();
}
