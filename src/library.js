// 资源库业务仅保存在插件独立存储中，不携带宿主路径、账号或原生播放内核。
import { favorites, catalog, remember, resource, resourceFolders, toTrack } from './store.js';
import { parseMagnet } from './magnet.js';
import { parseMediaLink, mediaType, parseResourceFileID, toFileTrack } from './media.js';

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
    searchHistory: listValue('resourceSearchHistory').map(entry => {
      const item = parseMagnet(entry.query);
      return item && stored[item.id] ? { ...entry, label: stored[item.id].name } : entry;
    }), favorites: Object.values(favorites()).map(latestTrack),
    folders: folders.map(folder => ({ id: folder.id, name: folder.name, createdAt: folder.createdAt, resources: folder.items.map(latestTrack) })),
    playbackHistory: listValue('resourcePlaybackHistory'), undoAvailable: !!host.storage.get('resourceUndo'),
  };
}

export async function resolveResourceFile(id, index, actions) {
  const item = resource(id), state = await actions.resourceAction({ id, action: 'inspect' });
  const file = state.files.find(file => file.index === index);
  if (!file) throw new Error('文件列表尚未就绪，请稍后刷新');
  const kind = file.mediaType || mediaType(file.name);
  if (!['music', 'video'].includes(kind)) throw new Error('这个文件不是可播放的音频或视频');
  if (!file.path && !file.url) throw new Error('这个文件尚未下载完成，请先下载');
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
  } else if (action === 'createFolder') {
    const folders = resourceFolders();
    if (folders.length >= 100) throw new Error('目录已达到 100 个，请先整理已有目录');
    let item;
    if (input.resourceId) item = resource(input.resourceId);
    else if (input.url) {
      item = parseMagnet(String(input.url).trim()) || parseMediaLink(String(input.url).trim());
      if (!item) throw new Error('请输入完整磁力链接或 HTTPS 音视频链接');
      remember([item]);
    }
    const folder = { id: 'folder-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10),
      name: libraryName(input.name), createdAt: Date.now(), items: item ? [item] : [] };
    writeLibraryValue('resourceFolders', [...folders, folder]);
  } else if (['renameFolder', 'removeFolder', 'addToFolder', 'removeFromFolder'].includes(action)) {
    const folders = resourceFolders(), folder = folders.find(folder => folder.id === input.id);
    if (!folder) throw new Error('目录不存在，请刷新后重试');
    if (action === 'renameFolder') folder.name = libraryName(input.name);
    if (action === 'addToFolder') {
      const item = resource(input.resourceId);
      if (!folder.items.some(existing => existing.id === item.id)) folder.items.push(item);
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
    const value = await resolveResourceFile(input.resourceId || input.id, input.fileIndex ?? 0, actions);
    playable = value.track;
    queue = value.state.files.filter(file => (file.path || file.url) && ['music', 'video'].includes(file.mediaType || mediaType(file.name)))
      .map(file => toFileTrack(value.item, file));
  } else if (action !== 'snapshot') throw new Error('不支持的资源库操作');
  return { ...resourceLibrarySnapshot(), ...(searchResult ? { searchResult } : {}), ...(playable ? { playable, queue } : {}), ...(downloads ? { downloads } : {}) };
}
