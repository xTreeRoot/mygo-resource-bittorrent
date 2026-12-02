// 山海通用资源插件：搜索、磁力解析、本地 BT 下载与独立收藏。
import { parseMagnet } from './src/magnet.js';
import { searchProviders } from './src/providers.js';
import { catalog, favorites, remember, resource, toTrack } from './src/store.js';

const pageSize = 20;
const searches = new Map();

function slice(items, offset) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效的分页偏移');
  const nextOffset = offset + pageSize;
  return { tracks: items.slice(offset, nextOffset).map(toTrack), more: nextOffset < items.length, nextOffset };
}

export async function search({ query, kind = 'tracks', offset = 0 }) {
  if (!['tracks', 'resources'].includes(kind)) return { tracks: [], more: false };
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效的分页偏移');
  const text = String(query || '').trim();
  if (!text) return { tracks: [], more: false };
  if (/^magnet:/i.test(text)) {
    const item = parseMagnet(text);
    if (!item) throw new Error('磁力链接缺少有效的资源哈希，请粘贴完整链接');
    remember([item]);
    return { tracks: offset === 0 ? [toTrack(item)] : [], more: false };
  }
  const engine = host.setting('searchEngine') || 'all';
  const key = `${engine}:${text}`;
  if (offset === 0) {
    const items = await searchProviders(text, engine);
    remember(items); searches.set(key, items);
    while (searches.size > 4) searches.delete(searches.keys().next().value);
  }
  if (!searches.has(key)) throw new Error('这次搜索已过期，请重新搜索');
  return slice(searches.get(key), offset);
}

export const searchResources = search;

export function home() {
  return { title: '磁力资源', sections: [{ links: [
    { title: '下载任务', page: 'downloads' }, { title: '本地收藏', page: 'favorites' },
  ] }] };
}

async function torrent(options) {
  if (!host.capabilities?.torrent || typeof host.torrent !== 'function') throw new Error('请升级到支持 BT 下载的山海版本');
  return await host.torrent(options);
}

export async function browse({ page }) {
  if (page === 'favorites') return { title: '本地收藏', sections: [{ tracks: Object.values(favorites()).map(toTrack), empty: '还没有收藏的资源' }] };
  if (page !== 'downloads') throw new Error('资源页面不存在');
  const tasks = await torrent({ action: 'list' });
  if (!Array.isArray(tasks)) throw new Error('下载任务返回格式错误');
  const items = tasks.flatMap((task) => {
    const magnet = parseMagnet(task.magnet);
    if (!magnet) return [];
    return [{ ...catalog()[magnet.id], ...magnet, name: task.name || catalog()[magnet.id]?.name || magnet.name, size: task.size, state: task.state }];
  });
  remember(items);
  return { title: '下载任务', sections: [{ tracks: items.map(toTrack), empty: '还没有下载任务' }] };
}

export async function resourceAction({ id, action }) {
  if (!['inspect', 'status', 'start', 'pause', 'resume'].includes(action)) throw new Error('不支持的资源操作');
  const item = resource(id);
  const identifiers = host.storage.get('engineIds') || {};
  const request = ['inspect', 'start'].includes(action) ? { action, magnet: item.magnet } : { action, id: identifiers[id] || id };
  const state = await torrent(request);
  if (!state || typeof state.id !== 'string' || !Array.isArray(state.files)) throw new Error('下载组件返回格式错误');
  identifiers[id] = state.id;
  host.storage.set('engineIds', identifiers);
  return { ...state, name: state.name || item.name };
}

export function account() { return { id: 'local', name: '本地收藏' }; }

export function like({ id, on }) {
  const all = favorites();
  if (on) all[id] = resource(id);
  else delete all[id];
  host.storage.set('favorites', all);
}

export function isLiked({ ids }) {
  const all = favorites();
  return Object.fromEntries(ids.map((id) => [id, Object.prototype.hasOwnProperty.call(all, id)]));
}

export function liked({ offset = 0 } = {}) { return slice(Object.values(favorites()), offset); }
