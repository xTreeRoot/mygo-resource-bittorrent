// 收藏使用宿主隔离存储；搜索缓存有数量上限，下载内容由宿主管理。
import { parseMagnet, sizeText } from './magnet.js';
import { parseMediaLink } from './media.js';

export const favorites = () => host.storage.get('favorites') || {};
export const catalog = () => host.storage.get('catalog') || {};
export const resourceFolders = () => host.storage.get('resourceFolders') || [];

export function remember(items) {
  const stored = catalog(), saved = favorites(), folders = resourceFolders(), entries = new Map();
  let changed = false;
  for (const item of items) {
    const previous = stored[item.id] || saved[item.id] || folders.flatMap(folder => folder.items || []).find(value => value.id === item.id);
    const value = { ...previous, ...item };
    if (item.namePending && previous?.name && !previous.namePending && !previous.name.startsWith('磁力资源 ')) {
      value.name = previous.name; value.namePending = false; value.magnet = previous.magnet || item.magnet;
    }
    if (JSON.stringify(stored[item.id]) !== JSON.stringify(value)) changed = true;
    entries.set(item.id, value);
  }
  for (const item of Object.values(stored)) if (!entries.has(item.id) && entries.size < 500) entries.set(item.id, item);
  if (changed) host.storage.set('catalog', Object.fromEntries(entries));
  // 已收藏/归档的独立副本也保存解析结果，不能依赖会淘汰的搜索缓存。
  let savedChanged = false, foldersChanged = false;
  for (const item of items) {
    const value = entries.get(item.id);
    if (saved[item.id] && JSON.stringify(saved[item.id]) !== JSON.stringify(value)) { saved[item.id] = value; savedChanged = true; }
    for (const folder of folders) folder.items = (folder.items || []).map(previous => {
      if (previous.id !== item.id || JSON.stringify(previous) === JSON.stringify(value)) return previous;
      foldersChanged = true; return value;
    });
  }
  if (savedChanged) host.storage.set('favorites', saved);
  if (foldersChanged) host.storage.set('resourceFolders', folders);
  return items.map(item => entries.get(item.id));
}

export function resource(id) {
  const value = catalog()[id] || favorites()[id] || resourceFolders().flatMap(folder => folder.items || []).find(item => item.id === id)
    || (host.storage.get('resourcePlaybackHistory') || []).find(entry => entry.resourceId === id)?.resourceItem;
  if (!value || !(parseMagnet(value.magnet) || parseMediaLink(value.url))) throw new Error('此资源记录不存在，请重新搜索');
  return value;
}

export function toTrack(item) {
  return {
    id: item.id, name: item.name, duration: 0,
    artists: [{ id: 'resource-index', name: item.provider || '本地资源' }],
    album: { id: 'bittorrent', name: '磁力资源' },
    resourceType: item.resourceType || 'other', resourceUrl: item.magnet || item.url,
    resourceSize: item.size, resourceSeeders: item.seeders, resourceSources: item.providers || [item.provider].filter(Boolean),
    resourceTransport: item.transport || 'torrent',
    description: item.namePending ? "正在获取资源名称与文件列表" : `${sizeText(item.size)}${item.seeders === undefined ? '' : ` · 做种 ${item.seeders}`}${item.state ? ` · ${stateText(item.state)}` : ''}`,
  };
}

export function stateText(state) {
  return { metadata: '获取文件列表', ready: '等待下载', downloading: '正在下载', paused: '已暂停', complete: '已完成', error: '下载出错' }[state] || state;
}
