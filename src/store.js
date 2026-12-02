// 收藏使用宿主隔离存储；搜索缓存有数量上限，下载内容由宿主管理。
import { parseMagnet, sizeText } from './magnet.js';

export const favorites = () => host.storage.get('favorites') || {};
export const catalog = () => host.storage.get('catalog') || {};

export function remember(items) {
  const entries = new Map(items.map((item) => [item.id, item]));
  for (const item of Object.values(catalog())) if (!entries.has(item.id) && entries.size < 500) entries.set(item.id, item);
  host.storage.set('catalog', Object.fromEntries(entries));
}

export function resource(id) {
  const value = favorites()[id] || catalog()[id];
  if (!value || !parseMagnet(value.magnet)) throw new Error('此资源记录不存在，请重新搜索');
  return value;
}

export function toTrack(item) {
  return {
    id: item.id, name: item.name, duration: 0,
    artists: [{ id: 'resource-index', name: item.provider || '本地资源' }],
    album: { id: 'bittorrent', name: '磁力资源' },
    resourceType: item.resourceType || 'other', resourceUrl: item.magnet,
    description: `${sizeText(item.size)}${item.seeders === undefined ? '' : ` · 做种 ${item.seeders}`}${item.state ? ` · ${stateText(item.state)}` : ''}`,
  };
}

export function stateText(state) {
  return { metadata: '获取文件列表', ready: '等待下载', downloading: '正在下载', paused: '已暂停', complete: '已完成', error: '下载出错' }[state] || state;
}
