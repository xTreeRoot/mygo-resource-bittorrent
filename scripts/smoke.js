// 实网只验证搜索响应合同，不添加任务或下载资源文件。
import { execFileSync } from 'node:child_process';
import { parseKnaben, parseTorrentsCSV } from '../src/providers.js';

const jobs = [
  ['Knaben', 'https://api.knaben.org/v1', ['-H', 'Content-Type: application/json', '--data', JSON.stringify({ query: 'ubuntu', search_field: 'title', order_by: 'seeders', order_direction: 'desc', size: 3, from: 0, hide_unsafe: true, hide_xxx: true })], parseKnaben],
  ['Torrents-CSV', 'https://torrents-csv.com/service/search?q=ubuntu&size=3', [], parseTorrentsCSV],
];
for (const [name, url, flags, parse] of jobs) {
  try {
    const body = execFileSync('curl', ['-fLsS', '--connect-timeout', '10', '--max-time', '20', ...flags, url], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const items = parse(JSON.parse(body));
    console.log(`${name}: 响应合同通过，${items.length} 个有效结果`);
  } catch (error) { console.error(`${name}: 未通过，${error.message.split('\n')[0]}`); process.exitCode = 1; }
}
