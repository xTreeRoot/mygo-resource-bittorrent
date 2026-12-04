import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import * as plugin from '../index.js';
import { mediaType, parseMediaLink, parseResourceFileID, resourceFileID } from '../src/media.js';

const hash = '1'.repeat(40), magnet = 'magnet:?xt=urn:btih:' + hash + '&dn=Mixed%20Media';
const values = new Map();
let files, requests;
beforeEach(() => {
  values.clear(); requests = [];
  files = [{ index: 0, name: 'album/song.flac', size: 100, downloaded: 100, path: '/sandbox/torrent/downloads/task/album/song.flac' },
    { index: 1, name: 'making-of.mkv', size: 200, downloaded: 20 }, { index: 2, name: 'cover.jpg', size: 50, downloaded: 50, path: '/sandbox/torrent/downloads/task/cover.jpg' }];
  globalThis.host = {
    storage: { get: key => structuredClone(values.get(key)), set: (key, value) => values.set(key, structuredClone(value)) },
    setting: () => 'all', capabilities: { torrent: true },
    torrent: async request => {
      requests.push(request);
      const state = { id: 'task', name: 'Mixed Media', magnet, state: 'downloading', files, progress: 0.5 };
      return request.action === 'list' ? [state] : state;
    },
  };
});

test('directories pin the entire resource when the transient search catalog expires', async () => {
  await plugin.search({ query: magnet });
  let library = await plugin.resourceLibrary({ action: 'createFolder', name: '我的目录', resourceId: hash });
  assert.equal(library.folders[0].resources[0].resourceUrl, magnet);
  const folderID = library.folders[0].id;
  values.set('catalog', {});
  const state = await plugin.resourceAction({ id: hash, action: 'inspect' });
  assert.equal(state.files.length, 3);
  assert.deepEqual(state.files.map(file => file.mediaType), ['music', 'video', 'image']);
  library = await plugin.resourceLibrary({ action: 'renameFolder', id: folderID, name: '新名称' });
  assert.equal(library.folders[0].name, '新名称');
});

test('playable files retain the source identity and do not pretend incomplete video can play', async () => {
  await plugin.search({ query: magnet });
  const library = await plugin.resourceLibrary({ action: 'playFile', resourceId: hash, fileIndex: 0 });
  assert.equal(library.playable.resourceParentId, hash);
  assert.equal(library.playable.resourceFileIndex, 0);
  assert.equal(library.playable.resourceType, 'music');
  assert.deepEqual(library.queue.map(item => item.resourceType), ['music']);
  const audio = await plugin.stream({ id: library.playable.id });
  assert.equal(audio.url, 'file:///sandbox/torrent/downloads/task/album/song.flac');
  await assert.rejects(plugin.resourceLibrary({ action: 'playFile', resourceId: hash, fileIndex: 1 }), /尚未下载完成/);
  await assert.rejects(plugin.resourceLibrary({ action: 'playFile', resourceId: hash, fileIndex: 2 }), /不是可播放/);
  assert.equal(requests.some(item => item.action === 'start'), false);
});

test('HTTPS HLS addresses play through the normal media contract without starting BT', async () => {
  const url = 'https://media.example/live/master.m3u8?token=public-demo';
  const result = await plugin.search({ query: url });
  assert.equal(result.tracks[0].resourceTransport, 'stream');
  const library = await plugin.resourceLibrary({ action: 'playFile', resourceId: result.tracks[0].id, fileIndex: 0 });
  assert.equal((await plugin.stream({ id: library.playable.id })).url, url);
  assert.equal((await plugin.video({ id: library.playable.id })).url, url);
  assert.equal(requests.length, 0);
  assert.equal(parseMediaLink('https://user:password@media.example/video.mp4'), null);
  assert.equal(parseMediaLink('file:///private/data/video.mp4'), null);
  assert.equal(parseMediaLink('https://media.example/not-a-media-page'), null);
});

test('playback history preserves resume position, can search its track, and survives catalog eviction', async () => {
  await plugin.search({ query: magnet });
  const playable = (await plugin.resourceLibrary({ action: 'playFile', resourceId: hash, fileIndex: 0 })).playable;
  await plugin.resourceLibrary({ action: 'recordPlayback', id: playable.id, track: playable, position: 98123, duration: 250000 });
  values.set('catalog', {});
  const library = await plugin.resourceLibrary();
  assert.equal(library.playbackHistory[0].position, 98123);
  assert.equal(library.playbackHistory[0].track.id, playable.id);
  assert.equal((await plugin.stream({ id: playable.id })).type, 'flac');
  await plugin.played({ id: playable.id });
  assert.equal((await plugin.resourceLibrary()).playbackHistory[0].position, 98123);
});

test('removing a history entry and clearing history are undoable without deleting files', async () => {
  await plugin.search({ query: magnet });
  const playable = (await plugin.resourceLibrary({ action: 'playFile', resourceId: hash, fileIndex: 0 })).playable;
  await plugin.resourceLibrary({ action: 'recordPlayback', id: playable.id, track: playable, position: 1000, duration: 10000 });
  let library = await plugin.resourceLibrary({ action: 'removePlaybackHistory', id: playable.id });
  assert.equal(library.playbackHistory.length, 0);
  assert.equal(library.undoAvailable, true);
  library = await plugin.resourceLibrary({ action: 'undo' });
  assert.equal(library.playbackHistory[0].position, 1000);
  await plugin.resourceLibrary({ action: 'clearPlaybackHistory' });
  library = await plugin.resourceLibrary({ action: 'undo' });
  assert.equal(library.playbackHistory.length, 1);
  assert.equal(requests.some(item => item.action === 'remove'), false);
});

test('folder membership deduplicates resources and folder removal is independent from downloads', async () => {
  await plugin.search({ query: magnet });
  const folderID = (await plugin.resourceLibrary({ action: 'createFolder', name: '收藏分类' })).folders[0].id;
  await plugin.resourceLibrary({ action: 'addToFolder', id: folderID, resourceId: hash });
  let library = await plugin.resourceLibrary({ action: 'addToFolder', id: folderID, resourceId: hash });
  assert.equal(library.folders[0].resources.length, 1);
  library = await plugin.resourceLibrary({ action: 'removeFolder', id: folderID });
  assert.equal(library.folders.length, 0);
  library = await plugin.resourceLibrary({ action: 'undo' });
  assert.equal(library.folders[0].id, folderID);
  assert.equal(requests.length, 0);
});

test('search history is deduplicated, clearable and undoable', async () => {
  await plugin.search({ query: magnet }); await plugin.search({ query: magnet });
  let library = await plugin.resourceLibrary();
  assert.equal(library.searchHistory.length, 1);
  assert.equal(library.searchHistory[0].query, magnet);
  await plugin.resourceLibrary({ action: 'clearSearchHistory' });
  library = await plugin.resourceLibrary({ action: 'undo' });
  assert.equal(library.searchHistory.length, 1);
});

test('file identities round-trip encoded URLs and classification separates every actual file', () => {
  const parent = 'url:https://media.example/movie.m3u8?x=中文:0';
  assert.deepEqual(parseResourceFileID(resourceFileID(parent, 2)), { parentID: parent, index: 2 });
  assert.equal(parseResourceFileID('resource-file:bad:-1'), null);
  assert.deepEqual(['song.FLAC', 'movie.MKV', 'cover.png', 'captions.srt', 'notes.txt', 'book.epub', 'file.zip'].map(mediaType), ['music', 'video', 'image', 'subtitle', 'text', 'book', 'other']);
});

test('download snapshots preserve resource-to-engine IDs for pause and resume', async () => {
  const library = await plugin.resourceLibrary({ action: 'downloads' });
  assert.equal(library.downloads[0].resource.id, hash);
  await plugin.resourceAction({ id: hash, action: 'pause' });
  assert.deepEqual(requests.at(-1), { action: 'pause', id: 'task' });
});


test('native resource library searches normalize empty filters to all resources', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async url => ({ ok: true, json: async () => url.includes('knaben')
    ? { hits: [{ title: 'Resource hub search', hash, seeders: 2 }] } : { torrents: [] } });
  try {
    const result = await plugin.resourceLibrary({ action: 'search', query: 'native-resource-hub', mediaType: '', sort: '', source: '' });
    assert.equal(result.searchResult.tracks.length, 1);
    assert.equal(result.searchHistory[0].query, 'native-resource-hub');
  } finally { globalThis.fetch = previous; }
});

test('selected files remain independent of their siblings, whole-resource pins, and search cache', async () => {
  const song = resourceFileID(hash, 0), cover = resourceFileID(hash, 2);
  await plugin.search({ query: magnet });
  plugin.like({ id: hash, on: true });
  let library = await plugin.resourceLibrary({ action: 'favoriteFiles', resourceId: hash, fileIndices: [0, 2, 0] });
  assert.equal(library.supportsFileSelection, true);
  assert.deepEqual(library.favorites.map(track => track.id), [hash, song, cover]);
  library = await plugin.resourceLibrary({ action: 'createFolder', name: '所选文件', resourceId: hash, fileIndices: [2] });
  const id = library.folders[0].id;
  assert.deepEqual(library.folders[0].resources.map(track => track.id), [cover]);
  library = await plugin.resourceLibrary({ action: 'addToFolder', id, resourceId: hash, fileIndices: [0, 2] });
  assert.deepEqual(library.folders[0].resources.map(track => track.id), [cover, song]);
  plugin.like({ id: hash, on: false });
  values.set('catalog', {});
  const state = await plugin.resourceAction({ id: song, action: 'inspect' });
  assert.deepEqual(state.files.map(file => file.index), [0]);
  assert.equal(state.name, 'song.flac');
  assert.equal(state.size, 100);
  files[1].path = '/sandbox/torrent/downloads/task/making-of.mkv';
  const playback = await plugin.resourceLibrary({ action: 'playFile', resourceId: song });
  assert.deepEqual(playback.queue.map(track => track.id), [song]);
  assert.equal(playback.playable.id, song);
  library = await plugin.resourceLibrary({ action: 'removeFromFolder', id, resourceId: song });
  assert.deepEqual(library.folders[0].resources.map(track => track.id), [cover]);
  assert.deepEqual(library.favorites.map(track => track.id), [song, cover]);
  assert.ok(requests.every(request => request.action === 'inspect'));
  assert.ok(!JSON.stringify(values.get('favorites')).includes('/sandbox/'));
});

test('an invalid selection cannot partially favorite files or create a whole-resource folder', async () => {
  await plugin.search({ query: magnet });
  await assert.rejects(plugin.resourceLibrary({ action: 'favoriteFiles', resourceId: hash, fileIndices: [0, 42] }), /不在列表/);
  await assert.rejects(plugin.resourceLibrary({ action: 'createFolder', name: '空选择', resourceId: hash, fileIndices: [] }), /有效的文件/);
  const library = await plugin.resourceLibrary();
  assert.deepEqual(library.favorites, []);
  assert.deepEqual(library.folders, []);
});
