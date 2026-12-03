// 资源库业务仅保存在插件独立存储中，不携带宿主路径、账号或原生播放内核。
import { favorites, catalog, remember, resource, resourceFolders, toTrack } from './store.js';
import { parseMagnet } from './magnet.js';
import { parseMediaLink, mediaType, parseResourceFileID, resourceFileID, toFileTrack } from './media.js';

const maximumLibraryBytes = 512 * 1024;
const listValue = key => host.storage.get(key) || [];

function writeLibraryValue(key, value) {
  if (JSON.stringify(value).length > maximumLibraryBytes) throw new Error('资源库内容过多，请先整理后再保存');
  host.storage.set(key, value);
}

function libraryName(value) {
  const name = String(value || '').trim();
  if (!name || name.length > 120) throw new Error('名称需要为 1–120 个字符');
  return name;
}

export function recordResourceSearch(query, item) {
  const now = Date.now();
  let entries = [{ id: String(now) + '-' + Math.random().toString(36).slice(2, 9), query, label: item?.name || query, at: now },
    ...listValue('resourceSearchHistory').filter(entry => entry.query !== query)].slice(0, 40);
  while (entries.length > 1 && JSON.stringify(entries).length > 100 * 1024) entries.pop();
  writeLibraryValue('resourceSearchHistory', entries);
}

function checkpoint(key, items) { writeLibraryValue('resourceUndo', { key, items }); }

function undoResourceLibrary() {
  const undo = host.storage.get('resourceUndo');
  if (!undo?.key || !Array.isArray(undo.items)) return;
  const current = listValue(undo.key), known = new Set(current.map(entry => entry.id));
  const restored = [...current, ...undo.items.filter(entry => !known.has(entry.id))];
  if (undo.key !== 'resourceFolders') restored.sort((a, b) => (b.updatedAt || b.at || 0) - (a.updatedAt || a.at || 0));
  writeLibraryValue(undo.key, restored);
  host.storage.set('resourceUndo', null);
}

export function resourceLibrarySnapshot() {
  const folders = resourceFolders(), stored = catalog();
  const latestTrack = item => toTrack(stored[item.id] || item);
  return {
    supportsFileSelection: true,
    searchHistory: listValue('resourceSearchHistory').map(entry => {
      const item = parseMagnet(entry.query);
      return item && stored[item.id] ? { ...entry, label: stored[item.id].name } : entry;
    }), favorites: Object.values(favorites()).map(latestTrack),
    folders: folders.map(folder => ({ id: folder.id, name: folder.name, createdAt: folder.createdAt, resources: folder.items.map(latestTrack) })),
    playbackHistory: listValue('resourcePlaybackHistory'), undoAvailable: !!host.storage.get('resourceUndo'),
  };
}

// 保存的是有稳定索引的文件引用。只读取已解析的元数据，不启动下载。
async function collectionItems(input, actions) {
  const saved = parseResourceFileID(input.resourceId);
  if (!saved && input.fileIndices === undefined) return [resource(input.resourceId)];
  if (saved && input.fileIndices !== undefined) throw new Error('请选择原资源中的文件');
  const indices = saved ? [saved.index] : input.fileIndices;
  if (!Array.isArray(indices) || !indices.length || indices.length > 500 ||
      !indices.every(index => Number.isSafeInteger(index) && index >= 0)) throw new Error('请选择有效的文件');
  const parentID = saved?.parentID ?? input.resourceId;
  if (saved) {
    const entry = favorites()[input.resourceId] ||
      resourceFolders().flatMap(folder => folder.items).find(item => item.id === input.resourceId);
    if (entry?.file) return [entry];
  }
  const state = await actions.resourceAction({ id: parentID, action: 'inspect' });
  const parent = resource(parentID), files = new Map(state.files.map(file => [file.index, file]));
  return [...new Set(indices)].map(index => {
    const file = files.get(index);
    if (!file) throw new Error('所选文件已不在列表中，请刷新后重试');
    return { id: resourceFileID(parentID, index), parent, file: {
      index, name: file.name, size: file.size, mediaType: file.mediaType || mediaType(file.name),
    } };
  });
}

export async function resolveResourceFile(id, index, actions) {
  const item = resource(id), state = await actions.resourceAction({ id, action: 'inspect' });
  const file = state.files.find(file => file.index === index);
  if (!file) throw new Error('文件列表尚未就绪，请稍后刷新');
  const kind = file.mediaType || mediaType(file.name);
  if (!['music', 'video'].includes(kind)) throw new Error('这个文件不是可播放的音频或视频');
  if (!file.path && !file.url && !file.streamable) throw new Error('这个文件尚未下载完成，请先下载');
  return { item, state, file: { ...file, mediaType: kind }, track: toFileTrack(item, { ...file, mediaType: kind }) };
}

export function recordResourcePlayback(input) {
  const parsed = parseResourceFileID(input.id);
  if (!parsed) throw new Error('播放记录的文件身份无效');
  const item = resource(parsed.parentID), entries = listValue('resourcePlaybackHistory');
  const previous = entries.find(entry => entry.id === input.id);
  const position = input.position ?? previous?.position ?? 0;
  const duration = input.duration ?? previous?.duration ?? 0;
  if (![position, duration].every(value => Number.isFinite(value) && value >= 0 && value <= 1e12)) throw new Error('播放进度无效');
  const track = input.track || previous?.track;
  if (!track || track.id !== input.id || track.resourceParentId !== item.id) throw new Error('播放记录缺少资源信息');
  const entry = { id: input.id, resourceId: item.id, resourceItem: item, fileIndex: parsed.index, track, mediaType: track.resourceType,
    position: duration > 0 ? Math.min(position, duration) : position, duration, updatedAt: Date.now() };
  writeLibraryValue('resourcePlaybackHistory', [entry, ...entries.filter(entry => entry.id !== input.id)].slice(0, 200));
}

export async function performResourceLibrary(input = {}, actions) {
  const action = input.action || 'snapshot';
  let searchResult, playable, queue, downloads;
  if (action === 'search') {
    searchResult = await actions.search({ query: input.query, offset: input.offset || 0, kind: 'resources',
      resourceType: input.mediaType || 'all', sort: input.sort || 'seeders', source: input.source || 'all', hideNoSeeders: input.hideNoSeeders });
  } else if (action === 'downloads') {
    downloads = await actions.downloads();
  } else if (action === 'favoriteFiles') {
    if (input.fileIndices === undefined && !parseResourceFileID(input.resourceId)) throw new Error('请先选择文件');
    const items = await collectionItems(input, actions);
    const saved = favorites();
    for (const item of items) saved[item.id] = item;
    writeLibraryValue('favorites', saved);
  } else if (action === 'createFolder') {
    let items = [];
    if (input.resourceId || input.fileIndices !== undefined) items = await collectionItems(input, actions);
    else if (input.url) {
      const item = parseMagnet(String(input.url).trim()) || parseMediaLink(String(input.url).trim());
      if (!item) throw new Error('请输入完整磁力链接或 HTTPS 音视频链接');
      items = remember([item]);
    }
    const folders = resourceFolders();
    if (folders.length >= 100) throw new Error('目录已达到 100 个，请先整理已有目录');
    const folder = { id: 'folder-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10),
      name: libraryName(input.name), createdAt: Date.now(), items };
    writeLibraryValue('resourceFolders', [...folders, folder]);
  } else if (['renameFolder', 'removeFolder', 'addToFolder', 'removeFromFolder'].includes(action)) {
    const additions = action === 'addToFolder' ? await collectionItems(input, actions) : [];
    const folders = resourceFolders(), folder = folders.find(folder => folder.id === input.id);
    if (!folder) throw new Error('目录不存在，请刷新后重试');
    if (action === 'renameFolder') folder.name = libraryName(input.name);
    if (additions.length) {
      const known = new Set(folder.items.map(item => item.id));
      folder.items.push(...additions.filter(item => !known.has(item.id)));
    }
    if (action === 'removeFromFolder') folder.items = folder.items.filter(item => item.id !== input.resourceId);
    if (action === 'removeFolder') checkpoint('resourceFolders', [folder]);
    writeLibraryValue('resourceFolders', action === 'removeFolder' ? folders.filter(item => item !== folder) : folders);
  } else if (['removeSearchHistory', 'clearSearchHistory', 'removePlaybackHistory', 'clearPlaybackHistory'].includes(action)) {
    const key = action.includes('Playback') ? 'resourcePlaybackHistory' : 'resourceSearchHistory', entries = listValue(key);
    const removed = action.startsWith('clear') ? entries : entries.filter(entry => entry.id === input.id);
    checkpoint(key, removed);
    writeLibraryValue(key, action.startsWith('clear') ? [] : entries.filter(entry => entry.id !== input.id));
  } else if (action === 'undo') undoResourceLibrary();
  else if (action === 'recordPlayback') recordResourcePlayback(input);
  else if (action === 'playFile') {
    const id = input.resourceId || input.id, selection = parseResourceFileID(id);
    const value = await resolveResourceFile(selection?.parentID ?? id, selection?.index ?? input.fileIndex ?? 0, actions);
    playable = value.track;
    queue = selection ? [playable] : value.state.files.filter(file => (file.path || file.url || file.streamable) && ['music', 'video'].includes(file.mediaType || mediaType(file.name)))
      .map(file => toFileTrack(value.item, file));
  } else if (action !== 'snapshot') throw new Error('不支持的资源库操作');
  return { ...resourceLibrarySnapshot(), ...(searchResult ? { searchResult } : {}), ...(playable ? { playable, queue } : {}), ...(downloads ? { downloads } : {}) };
}
