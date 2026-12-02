// 搜索适配参考 Maglev utils/search/providers/{knaben,torrentscsv}.ts（GPL-3.0）；见 NOTICE。
import { makeMagnet, parseMagnet } from './magnet.js';

const limit = 100;

export async function searchRequestApi(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) throw new Error(`搜索服务返回 HTTP ${response.status}`);
    return await response.json();
  } finally { clearTimeout(timer); }
}

export function parseKnaben(data) {
  if (!Array.isArray(data?.hits)) throw new Error('Knaben 返回格式已变化');
  return data.hits.flatMap((hit) => {
    if (typeof hit.title !== 'string' || !hit.title.trim()) return [];
    const magnet = parseMagnet(hit.magnetUrl) || parseMagnet(makeMagnet(hit.hash || '', hit.title));
    if (!magnet) return [];
    const category = Math.floor(Number(hit.categoryId?.[0]) / 1000000);
    const resourceType = category === 1 ? 'music' : [2, 3, 6].includes(category) ? 'video' : category === 9 ? 'book' : [4, 7].includes(category) ? 'software' : 'other';
    return [{ ...magnet, name: hit.title, size: safeCount(hit.bytes), seeders: safeCount(hit.seeders), provider: 'Knaben', resourceType }];
  });
}

export function parseTorrentsCSV(data) {
  if (!Array.isArray(data?.torrents)) throw new Error('Torrents-CSV 返回格式已变化');
  return data.torrents.flatMap((hit) => {
    if (typeof hit.name !== 'string' || !hit.name.trim()) return [];
    const magnet = parseMagnet(makeMagnet(hit.infohash || '', hit.name));
    return magnet ? [{ ...magnet, name: hit.name, size: safeCount(hit.size_bytes), seeders: safeCount(hit.seeders), provider: 'Torrents-CSV', resourceType: 'other' }] : [];
  });
}

function safeCount(value) { return Number.isSafeInteger(value) && value >= 0 ? value : undefined; }

async function knaben(query) {
  return parseKnaben(await searchRequestApi('https://api.knaben.org/v1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, search_field: 'title', order_by: 'seeders', order_direction: 'desc', size: limit, from: 0, hide_unsafe: true, hide_xxx: true }),
  }));
}

async function torrentscsv(query) {
  return parseTorrentsCSV(await searchRequestApi(`https://torrents-csv.com/service/search?q=${encodeURIComponent(query)}&size=${limit}`, { headers: { Accept: 'application/json' } }));
}

export async function searchProviders(query, engine) {
  if (!['all', 'knaben', 'torrentscsv'].includes(engine)) throw new Error('请选择有效的搜索源');
  const providers = engine === 'knaben' ? [knaben] : engine === 'torrentscsv' ? [torrentscsv] : [knaben, torrentscsv];
  const results = await Promise.allSettled(providers.map((provider) => provider(query)));
  if (results.every((result) => result.status === 'rejected')) throw new Error(`资源搜索失败：${results.map((result) => result.reason?.message || '服务不可用').join('；')}`);
  const merged = new Map();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const item of result.value) {
      const previous = merged.get(item.id);
      const best = !previous || (item.seeders ?? -1) > (previous.seeders ?? -1) ? item : previous;
      merged.set(item.id, { ...best, providers: [...new Set([...(previous?.providers || []), ...(item.providers || [item.provider])])].filter(Boolean) });
    }
  }
  const names = engine === 'knaben' ? ['Knaben'] : engine === 'torrentscsv' ? ['Torrents-CSV'] : ['Knaben', 'Torrents-CSV'];
  return { items: [...merged.values()].sort((a, b) => (b.seeders ?? -1) - (a.seeders ?? -1)),
    sources: results.map((result, index) => ({ name: names[index], state: result.status === 'fulfilled' ? 'complete' : 'error', count: result.status === 'fulfilled' ? result.value.length : 0 })) };
}
