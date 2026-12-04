// 山海通用资源插件：搜索、磁力解析、本地 BT 下载与独立收藏。
import { parseMagnet } from './src/magnet.js';
import { searchProviders } from './src/providers.js';
import { catalog, favorites, remember, resource, toTrack } from './src/store.js';
import { parseMediaLink, mediaType, mediaExtension, parseResourceFileID, localFileURL } from './src/media.js';
import { performResourceLibrary, resourceLibrarySnapshot, recordResourceSearch, resolveResourceFile, recordResourcePlayback } from './src/library.js';

const pageSize = 20;
const searches = new Map();

function slice(items, offset) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效的分页偏移');
  const nextOffset = offset + pageSize;
  return { tracks: items.slice(offset, nextOffset).map(toTrack), more: nextOffset < items.length, nextOffset };
}

export async function search({ query, kind = 'tracks', offset = 0, resourceType = 'all', sort = 'seeders', source = 'all', hideNoSeeders = false, refresh = false }) {
  if (!['tracks', 'resources'].includes(kind)) return { tracks: [], more: false };
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效的分页偏移');
  const text = String(query || '').trim();
  if (!text) return { tracks: [], more: false };
  if (/^(magnet:|https:\/\/)/i.test(text)) {
    const parsed = parseMagnet(text) || parseMediaLink(text);
    if (!parsed) throw new Error('磁力链接缺少有效的资源哈希，请粘贴完整链接');
    const [item] = remember([parsed]);
    if (offset === 0) recordResourceSearch(text, item);
    return { tracks: offset === 0 ? [toTrack(item)] : [], more: false, total: 1 };
  }
  const engine = host.setting('searchEngine') || 'all';
  const key = `${engine}:${text}`;
  if (offset === 0) {
    recordResourceSearch(text);
    if (refresh || !searches.has(key) || Date.now() - searches.get(key).at > 5 * 60 * 1000) {
      const report = await searchProviders(text, engine);
      remember(report.items); searches.set(key, { ...report, at: Date.now() });
    }
    while (searches.size > 4) searches.delete(searches.keys().next().value);
  }
  if (!searches.has(key)) throw new Error('这次搜索已过期，请重新搜索');
  if (!['all', 'music', 'video', 'mixed', 'image', 'book', 'software', 'other'].includes(resourceType)) throw new Error('资源类型无效');
  if (!['seeders', 'size', 'name'].includes(sort)) throw new Error('排序方式无效');
  if (!['all', 'Knaben', 'Torrents-CSV'].includes(source)) throw new Error('搜索源筛选无效');
  const report = searches.get(key);
  const items = report.items.filter(item => (resourceType === 'all' || item.resourceType === resourceType)
    && (source === 'all' || (item.providers || [item.provider]).includes(source)) && (!hideNoSeeders || item.seeders !== 0));
  items.sort(sort === 'size' ? (a, b) => (a.size ?? Infinity) - (b.size ?? Infinity) : sort === 'name' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => (b.seeders ?? -1) - (a.seeders ?? -1));
  return { ...slice(items, offset), total: items.length, resourceSources: report.sources,
    warnings: report.sources.filter(item => item.state === 'error').map(item => `${item.name} 暂不可用，已显示其他来源的结果`) };
}

export const searchResources = search;

export function home() {
  const library = resourceLibrarySnapshot();
  return { title: '磁力资源', sections: [
    { title: '搜索历史', links: library.searchHistory.slice(0, 8).map(entry => ({ title: entry.label, page: 'search:' + encodeURIComponent(entry.query) })) },
    { title: '我的目录', links: library.folders.map(folder => ({ title: folder.name, subtitle: `${folder.resources.length} 条资源`, page: 'folder:' + folder.id })) },
    { title: '最近收藏', tracks: library.favorites.slice(0, 6), morePage: 'favorites', empty: '搜索资源后可以收藏到本机' },
  ] };
}

async function torrent(options) {
  if (!host.capabilities?.torrent || typeof host.torrent !== 'function') throw new Error('请升级到支持 BT 下载的山海版本');
  return await host.torrent(options);
}

function resourceFiles(files) {
  return files.map(file => {
    const kind = mediaType(file.name);
    return { ...file, mediaType: kind, streamable: host.capabilities?.torrentStreaming === true
      && file.streamable === true && mediaExtension(file.name) !== 'm3u8' && (kind === 'music' || kind === 'video') };
  });
}

export async function browse({ page }) {
  if (page.startsWith('search:')) return { title: '搜索结果', sections: [{ tracks: (await search({ query: decodeURIComponent(page.slice(7)) })).tracks }] };
  if (page === 'folders') return { title: '我的目录', sections: [{ links: resourceLibrarySnapshot().folders.map(folder => ({ title: folder.name, page: 'folder:' + folder.id })) }] };
  if (page.startsWith('folder:')) {
    const folder = resourceLibrarySnapshot().folders.find(item => item.id === page.slice(7));
    if (!folder) throw new Error('目录不存在');
    return { title: folder.name, sections: [{ tracks: folder.resources, empty: '目录中还没有资源' }] };
  }
  if (page === 'watch-history') return { title: '观看历史', sections: [{ tracks: resourceLibrarySnapshot().playbackHistory.map(entry => entry.track), empty: '播放资源后可以在这里继续观看' }] };
  if (page === 'favorites') return { title: '本地收藏', sections: [{ tracks: Object.values(favorites()).map(toTrack), empty: '还没有收藏的资源' }] };
  if (page !== 'downloads') throw new Error('资源页面不存在');
  return { title: '下载任务', sections: [{ tracks: (await resourceDownloads()).map(entry => entry.resource), empty: '还没有下载任务' }] };
}

// 元数据与本地核对阶段不冒充下载进度，等待超时只给轻提示。
function transferFeedback(state) {
  let message = state.message || '';
  if (state.state === 'restoring') message = '已发现本地文件，正在恢复文件列表；原文件会保留';
  if (['metadata', 'restoring'].includes(state.state) && state.metadataWaitSeconds >= 20) {
    message += (message ? '。' : '') + '暂未获取到名称和文件列表，仍在尝试，可稍后重新解析';
  }
  return { ...state, message };
}

async function resourceDownloads() {
  const tasks = await torrent({ action: 'list' });
  if (!Array.isArray(tasks)) throw new Error('下载任务返回格式错误');
  const identifiers = host.storage.get('engineIds') || {};
  const stored = catalog(), updates = [];
  const entries = tasks.flatMap((task) => {
    const magnet = parseMagnet(task.magnet);
    if (!magnet) return [];
    identifiers[magnet.id] = task.id;
    const previous = stored[magnet.id];
    const files = resourceFiles(task.files);
    const resolved = files.length > 0 && typeof task.name === 'string' && task.name.trim();
    const kinds = [...new Set(files.map(file => file.mediaType).filter(kind => ['music', 'video'].includes(kind)))];
    const item = { ...previous, ...magnet, name: resolved ? task.name : previous?.name || magnet.name,
      namePending: resolved ? false : previous?.namePending ?? magnet.namePending,
      size: task.size ?? previous?.size, state: task.state,
      resourceType: kinds.length > 1 ? 'mixed' : kinds[0] || previous?.resourceType || 'other' };
    updates.push(item);
    return [{ resource: toTrack(item), state: { ...transferFeedback(task), transport: 'torrent', files } }];
  });
  if (updates.length) remember(updates);
  if (JSON.stringify(host.storage.get('engineIds') || {}) !== JSON.stringify(identifiers)) host.storage.set('engineIds', identifiers);
  return entries;
}

export async function resourceAction({ id, action, fileIndex }) {
  if (!['inspect', 'status', 'start', 'startFile', 'pause', 'resume', 'remove'].includes(action)) throw new Error('不支持的资源操作');
  const selection = parseResourceFileID(id);
  if (selection) {
    if (action === 'remove') throw new Error('请在下载列表删除原资源任务');
    const useFile = action === 'startFile' || (action === 'start' && host.capabilities?.torrentFileSelection);
    const state = await resourceAction({ id: selection.parentID, action: useFile ? 'startFile' : action, fileIndex: selection.index });
    const files = state.files.filter(file => file.index === selection.index);
    return { ...state, size: files[0]?.size, name: files[0]?.name.split(/[\\/]/).pop(), files };
  }
  if (action === 'startFile' && (!host.capabilities?.torrentFileSelection || !Number.isSafeInteger(fileIndex) || fileIndex < 0)) {
    throw new Error('请升级山海并重新选择要下载的文件');
  }

  const item = resource(id);
  if (item.transport === 'stream') {
    if (!['inspect', 'status'].includes(action)) throw new Error('这个资源可直接播放，无需创建 BT 下载任务');
    return { id: item.id, name: item.name, state: 'ready', transport: 'stream', files: [{ index: 0, name: item.name, mediaType: item.resourceType, url: item.url, size: 0, downloaded: 0 }] };
  }
  const identifiers = host.storage.get('engineIds') || {};
  const request = action === 'startFile' ? { action: 'start', magnet: item.magnet, index: fileIndex }
    : ['inspect', 'start'].includes(action) ? { action, magnet: item.magnet } : { action, id: identifiers[id] || id };
  const state = await torrent(request);
  if (action === 'remove') {
    if (state?.removed !== true) throw new Error('下载任务未删除');
    delete identifiers[id];
    host.storage.set('engineIds', identifiers);
    return { id, state: 'removed', transport: 'torrent', files: [] };
  }
  if (!state || typeof state.id !== 'string' || !Array.isArray(state.files)) throw new Error('下载组件返回格式错误');
  if (identifiers[id] !== state.id) {
    identifiers[id] = state.id;
    host.storage.set('engineIds', identifiers);
  }
  const files = resourceFiles(state.files);
  if (files.length && typeof state.name === 'string' && state.name.trim()) {
    const kinds = [...new Set(files.map(file => file.mediaType).filter(kind => ['music', 'video'].includes(kind)))];
    const resourceSize = state.selection?.length ? files.reduce((sum, file) => sum + (file.size || 0), 0) : state.size;
    remember([{ ...item, name: state.name, namePending: false, size: resourceSize ?? item.size,
      resourceType: kinds.length > 1 ? 'mixed' : kinds[0] || item.resourceType || 'other' }]);
  }
  return { ...transferFeedback(state), transport: 'torrent', name: files.length ? state.name || item.name : item.name, files };
}

export async function resourceLibrary(input = {}) {
  return await performResourceLibrary(input, { search, resourceAction, downloads: resourceDownloads });
}

export async function pauseResourceDownloads() {
  return await torrent({ action: 'pauseAll' });
}

async function resolvePlayableResource(id) {
  const file = parseResourceFileID(id);
  if (!file) throw new Error('请选择资源里的一个音频或视频文件');
  return await resolveResourceFile(file.parentID, file.index, { resourceAction });
}

export async function track({ id }) { return (await resolvePlayableResource(id)).track; }

async function playbackURL({ file, state }) {
  if (file.url) return file.url;
  if (file.path) return localFileURL(file.path);
  const result = await torrent({ action: 'stream', id: state.id, index: file.index });
  if (typeof result?.url !== 'string' || !result.url) throw new Error('无法启动边下边播，请稍后重试');
  return result.url;
}

export async function stream({ id }) {
  const value = await resolvePlayableResource(id);
  return { url: await playbackURL(value), decoder: 'universal', type: mediaExtension(value.file.name), size: value.file.size || 0 };
}

export async function video({ id }) {
  const value = await resolvePlayableResource(id);
  if (value.file.mediaType !== 'video') throw new Error('这个文件不包含视频');
  return { url: await playbackURL(value), decoder: 'universal', type: mediaExtension(value.file.name) };
}

export async function played({ id }) {
  const value = await resolvePlayableResource(id);
  recordResourcePlayback({ id, track: value.track });
}

export function account() { return { id: 'local', name: '本地收藏' }; }

export function like({ id, on }) {
  if (on && parseResourceFileID(id)) return resourceLibrary({ action: 'favoriteFiles', resourceId: id });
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
