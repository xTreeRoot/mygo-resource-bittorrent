// 媒体身份与类型判断。最终解码与轨道识别由宿主原生播放器完成。
const audioExtensions = new Set(['mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'aiff', 'aif', 'alac', 'ape', 'wv', 'wma', 'ac3', 'dts', 'm4b']);
const videoExtensions = new Set(['mp4', 'mkv', 'webm', 'mov', 'm4v', 'avi', 'ts', 'm2ts', 'mpeg', 'mpg', 'ogv', 'flv', 'wmv', 'm3u8']);
const imageExtensions = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'avif', 'bmp']);

export function mediaExtension(name) {
  return String(name || '').split(/[?#]/, 1)[0].split('.').pop().toLowerCase();
}

export function mediaType(name) {
  const extension = mediaExtension(name);
  if (audioExtensions.has(extension)) return 'music';
  if (videoExtensions.has(extension)) return 'video';
  if (imageExtensions.has(extension)) return 'image';
  if (['epub', 'pdf', 'mobi', 'azw', 'azw3', 'fb2', 'cbz', 'cbr'].includes(extension)) return 'book';
  if (['txt', 'md', 'log', 'csv'].includes(extension)) return 'text';
  if (['srt', 'ass', 'ssa', 'vtt'].includes(extension)) return 'subtitle';
  return 'other';
}

export function parseMediaLink(text) {
  if (typeof text !== 'string' || text.length > 8192 || /[\s\u0000-\u001f\u007f]/.test(text)) return null;
  const match = /^https:\/\/([^/?#]+)(\/[^?#]*)?(?:[?#]|$)/i.exec(text);
  if (!match || match[1].includes('@') || !match[2]) return null;
  const kind = mediaType(match[2]);
  if (!['music', 'video'].includes(kind)) return null;
  let name;
  try { name = decodeURIComponent(match[2].split('/').pop()); } catch { return null; }
  return { id: 'url:' + text, url: text, name, resourceType: kind, transport: 'stream', provider: '播放链接', providers: ['播放链接'] };
}

export function resourceFileID(parentID, index) {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('文件索引无效');
  return 'resource-file:' + encodeURIComponent(parentID) + ':' + index;
}

export function parseResourceFileID(id) {
  if (typeof id !== 'string' || !id.startsWith('resource-file:')) return null;
  const at = id.lastIndexOf(':'), index = Number(id.slice(at + 1));
  if (at <= 14 || !/^\d+$/.test(id.slice(at + 1)) || !Number.isSafeInteger(index)) return null;
  try { return { parentID: decodeURIComponent(id.slice(14, at)), index }; } catch { return null; }
}

export function toFileTrack(item, file) {
  return {
    id: resourceFileID(item.id, file.index), name: String(file.name).split(/[\\/]/).pop(), duration: 0,
    artists: [{ id: 'resource-library', name: '本地资源' }], album: { id: item.id, name: item.name },
    resourceType: file.mediaType || mediaType(file.name), resourceParentId: item.id, resourceFileIndex: file.index,
  };
}

export function localFileURL(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || /[\u0000\r\n]/.test(path)) throw new Error('下载文件路径无效');
  return 'file://' + path.split('/').map(encodeURIComponent).join('/');
}
